<?php

declare(strict_types=1);

use Illuminate\Support\Facades\DB;
use Vaulter\Drive\Access\Roles\RoleRegistry;
use Vaulter\Drive\Access\ValueObjects\Subject;
use Vaulter\Drive\Data\Access\GrantInput;
use Vaulter\Drive\Facades\Vaulter;
use Vaulter\Drive\Testing\Drive\DriveTestHelpers;
use Vaulter\Media\Contracts\Cas\BlobPins;
use Vaulter\Schema\SchemaHelpers;
use Vaulter\Slides\Operations\LaravelSlidesExchangeOperations;
use Vaulter\Testing\Fixtures\TestUser;

beforeEach(function (): void {
    $this->artisan('migrate:fresh')->assertSuccessful();
    $this->actor = (new TestUser)->forceFill(['id' => 1]);
    $this->actingAs($this->actor);
    $this->driveHandle = Vaulter::drive(DriveTestHelpers::host());
    $this->driveId = (string) $this->driveHandle->model()->getKey();
});

it('creates a presentation, projects audience without leaks, updates outline atomically, and enforces ETag and idempotency', function (): void {
    $created = $this->postJson('/api/vaulter-slides/v1/drives/'.$this->driveId.'/presentations', [
        'name' => 'Q4 Board Deck',
        'deck' => [
            'deckId' => 'deck-board-q4',
            'revision' => 'rev-1',
            'title' => 'Q4 Board Deck',
            'sourceFormat' => 'pptx',
            'slideWidth' => 1280,
            'slideHeight' => 720,
            'unsupportedParts' => [
                [
                    'partRef' => 'ppt/customXml/deckSecret.xml',
                    'contentType' => 'application/xml',
                    'reason' => 'Preserved custom XML',
                    'rawXmlOrPayload' => '<secret>BOARD_ONLY</secret>',
                ],
            ],
            'slides' => [
                [
                    'slideId' => 'slide-intro',
                    'hidden' => false,
                    'notes' => 'CONFIDENTIAL_SPEAKER_NOTE',
                    'layout' => 'title',
                    'background' => ['kind' => 'solid', 'value' => '#ffffff'],
                    'shapes' => [
                        [
                            'kind' => 'text',
                            'shapeId' => 'shape-heading',
                            'layerOrder' => 10,
                            'geometry' => ['x' => 80, 'y' => 120, 'width' => 800, 'height' => 90],
                            'runs' => [
                                ['text' => 'Board Summary', 'font' => ['family' => 'Inter', 'sizePt' => 40, 'bold' => true]],
                            ],
                        ],
                    ],
                ],
                [
                    'slideId' => 'slide-hidden-backup',
                    'hidden' => true,
                    'notes' => 'HIDDEN_BACKUP_NOTE',
                    'layout' => 'blank',
                    'background' => ['kind' => 'solid', 'value' => '#eeeeee'],
                    'shapes' => [],
                ],
            ],
        ],
    ])->assertCreated();

    $nodeId = (string) $created->json('data.node.id');
    $etag = (string) $created->headers->get('ETag');
    expect($nodeId)->not->toBe('')
        ->and($etag)->toContain($nodeId)
        ->and($created->headers->get('Cache-Control'))->toContain('no-store');

    // Audience view strips notes, hidden slides, sourceIndex, and unsupportedParts
    $audience = $this->getJson('/api/vaulter-slides/v1/presentations/'.$nodeId.'?role=audience')
        ->assertOk()
        ->assertHeader('ETag', $etag);
    expect($audience->headers->get('Cache-Control'))->toContain('no-store');
    $audienceBody = $audience->getContent();
    expect($audienceBody)->toBeString()
        ->and($audienceBody)->not->toContain('CONFIDENTIAL_SPEAKER_NOTE')
        ->and($audienceBody)->not->toContain('slide-hidden-backup')
        ->and($audienceBody)->not->toContain('BOARD_ONLY')
        ->and($audienceBody)->not->toContain('"sourceIndex"')
        ->and($audience->json('data.deck.slides'))->toHaveCount(1)
        ->and($audience->json('data.deck.slides.0.audienceIndex'))->toBe(0);

    // Presenter view includes notes and hidden slides
    $presenter = $this->getJson('/api/vaulter-slides/v1/presentations/'.$nodeId.'?role=presenter')->assertOk();
    expect($presenter->json('data.deck.slides'))->toHaveCount(2)
        ->and($presenter->json('data.deck.slides.0.notes'))->toBe('CONFIDENTIAL_SPEAKER_NOTE')
        ->and($presenter->json('data.deck.slides.1.hidden'))->toBeTrue();

    // Missing If-Match / X-Vaulter-If-Match returns 428 RFC 9457 problem+json
    $missingPrecondition = $this->postJson('/api/vaulter-slides/v1/presentations/'.$nodeId.'/commands', [
        'command_id' => 'cmd-missing-etag',
        'operation' => ['type' => 'set_slide_notes', 'slideId' => 'slide-intro', 'notes' => 'Updated'],
    ])->assertStatus(428);
    expect($missingPrecondition->headers->get('Content-Type'))->toContain('application/problem+json')
        ->and($missingPrecondition->headers->get('Cache-Control'))->toContain('no-store')
        ->and($missingPrecondition->json('code'))->toBe('precondition_required')
        ->and($missingPrecondition->json('detail'))->toBeString();

    // Stale ETag returns 412
    $this->postJson('/api/vaulter-slides/v1/presentations/'.$nodeId.'/commands', [
        'command_id' => 'cmd-stale-etag',
        'operation' => ['type' => 'set_slide_notes', 'slideId' => 'slide-intro', 'notes' => 'Updated'],
    ], ['If-Match' => '"'.$nodeId.'.0.999"'])->assertStatus(412)
        ->assertJsonPath('code', 'precondition_failed');

    // Valid command via X-Vaulter-If-Match commits atomically and updates projection
    $commitPayload = [
        'command_id' => 'cmd-notes-1',
        'operation' => ['type' => 'set_slide_notes', 'slideId' => 'slide-intro', 'notes' => 'UPDATED_BOARD_NOTES'],
    ];
    $committed = $this->postJson('/api/vaulter-slides/v1/presentations/'.$nodeId.'/commands', $commitPayload, [
        'X-Vaulter-If-Match' => $etag,
    ])->assertOk();
    $nextEtag = (string) $committed->headers->get('ETag');
    expect($nextEtag)->not->toBe($etag)
        ->and($committed->json('data.state'))->toBe('committed')
        ->and($committed->json('data.receipt_id'))->toBeString()
        ->and($committed->json('data.inverse.notes'))->toBe('CONFIDENTIAL_SPEAKER_NOTE');

    // Idempotent replay with same command_id and payload returns same receipt
    $replayed = $this->postJson('/api/vaulter-slides/v1/presentations/'.$nodeId.'/commands', $commitPayload, [
        'If-Match' => $etag,
    ])->assertOk();
    expect($replayed->json('data.receipt_id'))->toBe($committed->json('data.receipt_id'));

    // Same command_id with different payload returns 409 idempotency_payload_mismatch
    $this->postJson('/api/vaulter-slides/v1/presentations/'.$nodeId.'/commands', [
        'command_id' => 'cmd-notes-1',
        'operation' => ['type' => 'set_slide_notes', 'slideId' => 'slide-intro', 'notes' => 'DIFFERENT_PAYLOAD'],
    ], ['If-Match' => $nextEtag])
        ->assertStatus(409)
        ->assertJsonPath('code', 'idempotency_payload_mismatch');

    // Command status lookup returns receipt
    $this->getJson('/api/vaulter-slides/v1/presentations/'.$nodeId.'/commands/cmd-notes-1')
        ->assertOk()
        ->assertJsonPath('data.receipt_id', $committed->json('data.receipt_id'));

    // Fast outline projection reflects updated notes for presenter and strips hidden/notes for audience
    $presenterOutline = $this->getJson('/api/vaulter-slides/v1/presentations/'.$nodeId.'/outline?role=presenter')->assertOk();
    expect($presenterOutline->json('data.slide_count'))->toBe(2)
        ->and($presenterOutline->json('data.hidden_slide_count'))->toBe(1)
        ->and($presenterOutline->json('data.notes_index_text'))->toContain('UPDATED_BOARD_NOTES');

    $audienceOutline = $this->getJson('/api/vaulter-slides/v1/presentations/'.$nodeId.'/outline?role=audience')->assertOk();
    expect($audienceOutline->json('data.slide_count'))->toBe(1)
        ->and($audienceOutline->getContent())->not->toContain('UPDATED_BOARD_NOTES')
        ->and($audienceOutline->getContent())->not->toContain('slide-hidden-backup');
});

it('exports PPTX and static copy via vaulter-media, checks idempotency, and reclaims expired jobs', function (): void {
    $created = $this->postJson('/api/vaulter-slides/v1/drives/'.$this->driveId.'/presentations', [
        'name' => 'Launch Keynote',
    ])->assertCreated();
    $nodeId = (string) $created->json('data.node.id');

    $pptxExport = $this->postJson('/api/vaulter-slides/v1/presentations/'.$nodeId.'/exports', [
        'kind' => 'export_pptx',
        'request_key' => 'exp-pptx-1',
    ])->assertCreated();
    $jobId = (string) $pptxExport->json('data.id');
    expect($pptxExport->json('data.state'))->toBe('succeeded')
        ->and($pptxExport->json('data.output_blob_id'))->not->toBeNull();

    // Replay returns 200 with same job ID; mismatched payload returns 409
    $this->postJson('/api/vaulter-slides/v1/presentations/'.$nodeId.'/exports', [
        'kind' => 'export_pptx',
        'request_key' => 'exp-pptx-1',
    ])->assertOk()->assertJsonPath('data.id', $jobId);

    $this->postJson('/api/vaulter-slides/v1/presentations/'.$nodeId.'/exports', [
        'kind' => 'export_static_copy',
        'request_key' => 'exp-pptx-1',
    ])->assertStatus(409)->assertJsonPath('code', 'idempotency_payload_mismatch');

    // Status and streaming download return valid PPTX ZIP bytes
    $this->getJson('/api/vaulter-slides/v1/presentations/'.$nodeId.'/exports/'.$jobId)
        ->assertOk()
        ->assertJsonPath('data.state', 'succeeded');

    $download = $this->get('/api/vaulter-slides/v1/presentations/'.$nodeId.'/exports/'.$jobId.'/download')
        ->assertOk();
    $binary = $download->streamedContent();
    expect(substr($binary, 0, 2))->toBe('PK')
        ->and($download->headers->get('Content-Type'))->toContain('presentationml.presentation');

    // Verify media pin exists, then expire job and run vaulter-slides:recover
    $pins = app(BlobPins::class);
    expect($pins->countByOwner()[LaravelSlidesExchangeOperations::OUTPUT_PIN_OWNER] ?? 0)->toBe(1);

    $schema = app(SchemaHelpers::class);
    DB::table($schema->table('slides_exchange_jobs'))
        ->where('id', $jobId)
        ->update([
            'created_at' => '2000-01-01 00:00:00',
            'keep_until' => '2000-01-02 00:00:00',
        ]);

    $this->artisan('vaulter-slides:recover')->assertSuccessful();
    expect($pins->countByOwner()[LaravelSlidesExchangeOperations::OUTPUT_PIN_OWNER] ?? 0)->toBe(0);
});

it('enforces real authorization, 404 masking, and 413 payload limits', function (): void {
    config(['vaulter-slides.max_body_bytes' => 512]);
    $created = $this->postJson('/api/vaulter-slides/v1/drives/'.$this->driveId.'/presentations', [
        'name' => 'Secret Deck',
    ])->assertCreated();
    $nodeId = (string) $created->json('data.node.id');

    // Oversized body returns 413 payload_too_large
    $this->postJson('/api/vaulter-slides/v1/presentations/'.$nodeId.'/commands', [
        'command_id' => 'too-big',
        'operation' => ['type' => 'set_slide_notes', 'slideId' => 's1', 'notes' => str_repeat('X', 1024)],
    ], ['If-Match' => (string) $created->headers->get('ETag')])
        ->assertStatus(413)
        ->assertJsonPath('code', 'payload_too_large');

    // Enable database permission driver and test unauthorized/previewer/reader ACL enforcement
    config(['vaulter-drive.access.permission_driver' => 'database']);
    $previewer = (new TestUser)->forceFill(['id' => 2]);
    $outsider = (new TestUser)->forceFill(['id' => 3]);

    // Grant PREVIEWER role (can View, cannot Edit or Download) to user 2
    $this->driveHandle->asSystem('test-grant')->access()->grant(
        $nodeId,
        new GrantInput(subject: Subject::ofModel($previewer), role: RoleRegistry::PREVIEWER),
    );

    // Outsider gets 404 on show and outline
    $this->actingAs($outsider);
    $this->getJson('/api/vaulter-slides/v1/presentations/'.$nodeId)->assertNotFound();
    $this->getJson('/api/vaulter-slides/v1/presentations/'.$nodeId.'/outline')->assertNotFound();

    // Previewer can read, cannot commit edits or create exports (masked as 404)
    $this->actingAs($previewer);
    $this->getJson('/api/vaulter-slides/v1/presentations/'.$nodeId)->assertOk();
    $this->postJson('/api/vaulter-slides/v1/presentations/'.$nodeId.'/commands', [
        'command_id' => 'unauth-edit',
        'operation' => ['type' => 'set_slide_notes', 'slideId' => 's1', 'notes' => 'nope'],
    ], ['If-Match' => (string) $created->headers->get('ETag')])->assertNotFound();
    $this->postJson('/api/vaulter-slides/v1/presentations/'.$nodeId.'/exports', [
        'kind' => 'export_pptx',
        'request_key' => 'unauth-export',
    ])->assertNotFound();
});
