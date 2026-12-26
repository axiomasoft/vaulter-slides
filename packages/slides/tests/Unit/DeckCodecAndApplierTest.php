<?php

declare(strict_types=1);

use Vaulter\Documents\Exceptions\InvalidDocumentContentException;
use Vaulter\Slides\Content\DeckCodec;
use Vaulter\Slides\Content\DeckCommandApplier;
use Vaulter\Slides\Content\DeckProjector;
use Vaulter\Slides\Data\SlidesErrorCode;
use Vaulter\Slides\Data\SlidesProblem;

/** @return array<string, mixed> */
function sampleSlidesDeck(): array
{
    return [
        'deckId' => 'deck-unit-1',
        'revision' => 'rev-1',
        'title' => 'Quarterly Deck',
        'sourceFormat' => 'pptx',
        'slideWidth' => 1280,
        'slideHeight' => 720,
        'unsupportedParts' => [
            [
                'partRef' => 'ppt/customXml/item1.xml',
                'contentType' => 'application/xml',
                'reason' => 'Deck custom XML preserved verbatim',
                'rawXmlOrPayload' => '<custom secret="true"/>',
            ],
        ],
        'slides' => [
            [
                'slideId' => 'slide-1',
                'hidden' => false,
                'notes' => 'SECRET_SPEAKER_NOTE_1',
                'layout' => 'title',
                'background' => ['kind' => 'solid', 'value' => '#ffffff'],
                'unsupportedParts' => [
                    [
                        'partRef' => 'ppt/comments/comment1.xml',
                        'contentType' => 'application/xml',
                        'reason' => 'Presenter comment part',
                        'rawXmlOrPayload' => '<cm>private</cm>',
                    ],
                ],
                'shapes' => [
                    [
                        'kind' => 'text',
                        'shapeId' => 'shape-title',
                        'layerOrder' => 10,
                        'geometry' => ['x' => 50, 'y' => 50, 'width' => 600, 'height' => 80],
                        'runs' => [
                            ['text' => 'Hello Slides', 'font' => ['family' => 'Inter', 'sizePt' => 36, 'bold' => true]],
                        ],
                    ],
                    [
                        'kind' => 'group',
                        'shapeId' => 'group-1',
                        'layerOrder' => 20,
                        'geometry' => ['x' => 50, 'y' => 160, 'width' => 500, 'height' => 200],
                        'children' => [
                            [
                                'kind' => 'text',
                                'shapeId' => 'nested-text',
                                'layerOrder' => 1,
                                'geometry' => ['x' => 10, 'y' => 10, 'width' => 200, 'height' => 40],
                                'runs' => [
                                    ['text' => 'Nested item', 'font' => ['family' => 'Inter', 'sizePt' => 18]],
                                ],
                            ],
                            [
                                'kind' => 'unsupported',
                                'shapeId' => 'nested-smartart',
                                'layerOrder' => 2,
                                'geometry' => ['x' => 220, 'y' => 10, 'width' => 200, 'height' => 80],
                                'part' => [
                                    'partRef' => 'ppt/diagrams/data1.xml',
                                    'contentType' => 'application/xml',
                                    'reason' => 'SmartArt preserved',
                                    'rawXmlOrPayload' => '<dgm:dataModel/>',
                                ],
                            ],
                        ],
                    ],
                ],
                'animations' => [
                    [
                        'animationId' => 'anim-1',
                        'targetShapeId' => 'nested-text',
                        'trigger' => 'onClick',
                        'effectType' => 'fadeIn',
                        'supported' => false,
                    ],
                ],
            ],
            [
                'slideId' => 'slide-hidden',
                'hidden' => true,
                'notes' => 'HIDDEN_NOTE',
                'layout' => 'blank',
                'background' => ['kind' => 'solid', 'value' => '#f8fafc'],
                'shapes' => [],
            ],
            [
                'slideId' => 'slide-3',
                'hidden' => false,
                'notes' => 'NOTE_3',
                'layout' => 'content',
                'background' => ['kind' => 'gradient', 'value' => 'linear-gradient(135deg, #fff, #e2e8f0)'],
                'shapes' => [],
            ],
        ],
    ];
}

it('validates decks strictly and rejects unsafe URLs, invalid fonts, and duplicate nested shape IDs', function (): void {
    $codec = new DeckCodec;
    $valid = $codec->decode(sampleSlidesDeck(), 1);
    expect($valid->sizeInBytes())->toBeGreaterThan(0);

    $badUrl = sampleSlidesDeck();
    $badUrl['slides'][0]['background'] = ['kind' => 'image', 'value' => 'javascript:alert(1)'];
    expect(fn (): mixed => $codec->decode($badUrl, 1))->toThrow(InvalidDocumentContentException::class);

    $badSvg = sampleSlidesDeck();
    $badSvg['slides'][0]['shapes'][] = [
        'kind' => 'image',
        'shapeId' => 'bad-img',
        'layerOrder' => 30,
        'geometry' => ['x' => 0, 'y' => 0, 'width' => 10, 'height' => 10],
        'assetRef' => 'data:image/svg+xml,<svg/>',
        'mimeType' => 'image/svg+xml',
    ];
    expect(fn (): mixed => $codec->decode($badSvg, 1))->toThrow(InvalidDocumentContentException::class);

    $badFont = sampleSlidesDeck();
    $badFont['slides'][0]['shapes'][0]['runs'][0]['font']['sizePt'] = 0;
    expect(fn (): mixed => $codec->decode($badFont, 1))->toThrow(InvalidDocumentContentException::class);

    $duplicateNested = sampleSlidesDeck();
    $duplicateNested['slides'][0]['shapes'][] = [
        'kind' => 'text',
        'shapeId' => 'nested-text',
        'layerOrder' => 99,
        'geometry' => ['x' => 0, 'y' => 0, 'width' => 50, 'height' => 50],
        'runs' => [['text' => 'Dup', 'font' => ['family' => 'Inter', 'sizePt' => 12]]],
    ];
    expect(fn (): mixed => $codec->decode($duplicateNested, 1))->toThrow(InvalidDocumentContentException::class);
});

it('projects decks strictly for audience without leaking notes, hidden slides, sourceIndex, animations, or unsupportedParts', function (): void {
    $projector = new DeckProjector;
    $audience = $projector->projectForRole(sampleSlidesDeck(), 'audience');

    $json = json_encode($audience, JSON_THROW_ON_ERROR);
    expect($audience['role'])->toBe('audience')
        ->and($audience['slides'])->toHaveCount(2)
        ->and($audience['slides'][0]['slideId'])->toBe('slide-1')
        ->and($audience['slides'][0]['audienceIndex'])->toBe(0)
        ->and($audience['slides'][1]['slideId'])->toBe('slide-3')
        ->and($audience['slides'][1]['audienceIndex'])->toBe(1)
        ->and(array_key_exists('unsupportedParts', $audience))->toBeFalse()
        ->and(array_key_exists('sourceIndex', $audience['slides'][0]))->toBeFalse()
        ->and(array_key_exists('notes', $audience['slides'][0]))->toBeFalse()
        ->and(array_key_exists('animations', $audience['slides'][0]))->toBeFalse()
        ->and(array_key_exists('unsupportedParts', $audience['slides'][0]))->toBeFalse()
        ->and($json)->not->toContain('SECRET_SPEAKER_NOTE_1')
        ->and($json)->not->toContain('slide-hidden')
        ->and($json)->not->toContain('customXml')
        ->and($json)->not->toContain('comment1.xml');
});

it('supports recursive group shape edits, refuses deleting groups with unsupported children, and computes reversible slide ops', function (): void {
    $applier = new DeckCommandApplier(new DeckCodec);
    $deck = sampleSlidesDeck();

    // Move nested shape inside group
    $moved = $applier->apply($deck, [
        'type' => 'move_shape',
        'slideId' => 'slide-1',
        'shapeId' => 'nested-text',
        'x' => 99,
        'y' => 77,
    ], 1);
    expect($moved['deck']->toArray()['slides'][0]['shapes'][1]['children'][0]['geometry']['x'])->toBe(99)
        ->and($moved['inverse'])->toBe([
            'type' => 'move_shape',
            'slideId' => 'slide-1',
            'shapeId' => 'nested-text',
            'x' => 10,
            'y' => 10,
        ]);

    // Refuse deleting group containing preserved unsupported shape
    try {
        $applier->apply($deck, [
            'type' => 'delete_shape',
            'slideId' => 'slide-1',
            'shapeId' => 'group-1',
        ], 1);
        test()->fail('Expected SlidesProblem when deleting group containing unsupported shape');
    } catch (SlidesProblem $problem) {
        expect($problem->errorCode)->toBe(SlidesErrorCode::UnsupportedTarget);
    }

    // Refuse adding shape colliding with nested child shapeId
    try {
        $applier->apply($deck, [
            'type' => 'add_shape',
            'slideId' => 'slide-1',
            'shape' => [
                'kind' => 'text',
                'shapeId' => 'nested-text',
                'layerOrder' => 50,
                'geometry' => ['x' => 0, 'y' => 0, 'width' => 100, 'height' => 40],
                'runs' => [['text' => 'Collision', 'font' => ['family' => 'Inter', 'sizePt' => 14]]],
            ],
        ], 1);
        test()->fail('Expected DuplicateShapeId when colliding with nested group child');
    } catch (SlidesProblem $problem) {
        expect($problem->errorCode)->toBe(SlidesErrorCode::DuplicateShapeId);
    }

    // Add, duplicate, set layout, set background, and delete slide
    $added = $applier->apply($deck, [
        'type' => 'add_slide',
        'slide' => [
            'slideId' => 'slide-new',
            'hidden' => false,
            'notes' => 'Fresh notes',
            'layout' => 'two-column',
            'background' => ['kind' => 'solid', 'value' => '#ffffff'],
            'shapes' => [],
        ],
    ], 1);
    expect($added['deck']->toArray()['slides'])->toHaveCount(4)
        ->and($added['inverse'])->toBe(['type' => 'delete_slide', 'slideId' => 'slide-new']);

    $duped = $applier->apply($added['deck']->toArray(), [
        'type' => 'duplicate_slide',
        'slideId' => 'slide-new',
        'newSlideId' => 'slide-dup',
    ], 2);
    expect($duped['deck']->toArray()['slides'])->toHaveCount(5)
        ->and($duped['inverse'])->toBe(['type' => 'delete_slide', 'slideId' => 'slide-dup']);

    $deleted = $applier->apply($duped['deck']->toArray(), $duped['inverse'], 3);
    expect($deleted['deck']->toArray()['slides'])->toHaveCount(4);
});
