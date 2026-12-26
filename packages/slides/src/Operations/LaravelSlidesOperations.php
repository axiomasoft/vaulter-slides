<?php

declare(strict_types=1);

namespace Vaulter\Slides\Operations;

use Illuminate\Database\Connection;
use Illuminate\Support\Str;
use Packman\Attributes\Api;
use stdClass;
use Vaulter\Database\VaulterDatabase;
use Vaulter\Documents\Contracts\AtomicDocumentMutation;
use Vaulter\Documents\Contracts\LockedDocumentMutation;
use Vaulter\Documents\Data\Snapshots\DocumentSnapshot;
use Vaulter\Documents\DocumentsManager;
use Vaulter\Documents\Exceptions\InvalidDocumentContentException;
use Vaulter\Documents\Exceptions\NotADocumentException;
use Vaulter\Drive\Exceptions\Access\PermissionDeniedException;
use Vaulter\Drive\Exceptions\Nodes\NodeNotFoundException;
use Vaulter\Drive\Exceptions\Nodes\StorageNotFoundException;
use Vaulter\Drive\Exceptions\Profiles\ProfileRestrictionException;
use Vaulter\Drive\Operations\DriveContext;
use Vaulter\Drive\Operations\NodeEditAccess;
use Vaulter\Drive\Vaulter;
use Vaulter\Schema\SchemaHelpers;
use Vaulter\Slides\Configuration\SlidesLimits;
use Vaulter\Slides\Content\DeckCodec;
use Vaulter\Slides\Content\DeckCommandApplier;
use Vaulter\Slides\Content\DeckProjector;
use Vaulter\Slides\Contracts\SlidesOperations;
use Vaulter\Slides\Data\SlidesCommandInput;
use Vaulter\Slides\Data\SlidesErrorCode;
use Vaulter\Slides\Data\SlidesMarker;
use Vaulter\Slides\Data\SlidesProblem;
use Vaulter\Slides\Projections\SlidesProjectionStore;
use Vaulter\Slides\Support\CanonicalJson;
use Vaulter\Slides\Support\HostKeyIdentity;
use Vaulter\Slides\Support\SlidesClock;
use Vaulter\Slides\Support\StrongEtag;
use Vaulter\Slides\Types\PresentationDocumentType;

#[Api(since: '1.0')]
final readonly class LaravelSlidesOperations implements SlidesOperations
{
    public function __construct(
        private DocumentsManager $documents,
        private AtomicDocumentMutation $mutations,
        private VaulterDatabase $database,
        private Vaulter $vaulter,
        private NodeEditAccess $editAccess,
        private SchemaHelpers $schema,
        private DeckCommandApplier $applier,
        private DeckProjector $projector,
        private SlidesProjectionStore $projections,
    ) {}

    /**
     * @param  array<string, mixed>|null $initialDeck
     * @return array<string, mixed>
     */
    public function create(
        DriveContext $context,
        string $name,
        ?string $parentId = null,
        ?array $initialDeck = null,
        ?string $templateNodeId = null,
        ?DriveContext $templateContext = null,
    ): array {
        $trimmedName = trim($name);
        if ($trimmedName === '' || strlen($trimmedName) > 255) {
            throw new SlidesProblem(SlidesErrorCode::InvalidRequest, 'Presentation name must be between 1 and 255 characters.');
        }

        $deckPayload = $this->resolveInitialDeck($trimmedName, $initialDeck, $templateNodeId, $templateContext);

        try {
            $node = $this->documents->forContext($context)->create(
                name: $trimmedName,
                type: PresentationDocumentType::KEY,
                content: $deckPayload,
                parent: $parentId,
            );
            $snapshot = $this->documents->forContext($context)->content($node->id);
        } catch (InvalidDocumentContentException $exception) {
            throw new SlidesProblem(SlidesErrorCode::InvalidRequest, $exception->getMessage());
        } catch (NodeNotFoundException|PermissionDeniedException|ProfileRestrictionException|StorageNotFoundException) {
            throw new SlidesProblem(SlidesErrorCode::ResourceUnavailable, 'Target drive or parent folder is unavailable.');
        }

        $tenantColumn = HostKeyIdentity::column($context->operation->tenant->id);
        $deckArray = $snapshot->content->toArray();

        $this->database->transaction(function (Connection $db) use ($snapshot, $tenantColumn, $deckArray): void {
            $this->projections->upsert(
                db: $db,
                documentId: $snapshot->documentId,
                tenantId: $tenantColumn,
                generation: $snapshot->epoch,
                position: $snapshot->stateVersion,
                deck: $deckArray,
            );
        });

        $marker = self::marker($snapshot);

        return [
            'node' => [
                'id' => $node->id,
                'name' => $node->name,
                'parent_id' => $node->parentId,
                'document_type' => PresentationDocumentType::KEY,
            ],
            'document_id' => $snapshot->documentId,
            'marker' => $marker->toArray(),
            'etag' => $marker->etag($node->id),
            'deck' => $this->projector->projectForRole($deckArray, 'presenter'),
        ];
    }

    /**
     * @return array<string, mixed>
     */
    public function show(DriveContext $context, string $nodeId, string $role = 'presenter'): array
    {
        if ($role !== 'presenter' && $role !== 'audience') {
            throw new SlidesProblem(SlidesErrorCode::InvalidRequest, 'role must be either "presenter" or "audience".');
        }

        $snapshot = $this->loadPresentation($context, $nodeId);
        $projected = $this->projector->projectForRole($snapshot->content->toArray(), $role);

        // Post-read ACL re-check (TOCTOU guard).
        $this->authorizeView($context, $nodeId);

        $marker = self::marker($snapshot);
        $canEdit = $role === 'presenter'
            && config()->boolean('vaulter-slides.commands', true)
            && $snapshot->editable
            && $this->editAccess->canEdit($context, $nodeId);

        return [
            'node_id' => $nodeId,
            'document_id' => $snapshot->documentId,
            'role' => $role,
            'marker' => $marker->toArray(),
            'etag' => $marker->etag($nodeId),
            'deck' => $projected,
            'commands' => $canEdit ? DeckCommandApplier::SUPPORTED_OPERATIONS : [],
        ];
    }

    /**
     * @return array<string, mixed>
     */
    public function outline(DriveContext $context, string $nodeId, string $role = 'presenter'): array
    {
        if ($role !== 'presenter' && $role !== 'audience') {
            throw new SlidesProblem(SlidesErrorCode::InvalidRequest, 'role must be either "presenter" or "audience".');
        }

        $snapshot = $this->loadPresentation($context, $nodeId);
        $tenantColumn = HostKeyIdentity::column($context->operation->tenant->id);
        $marker = self::marker($snapshot);

        $summary = $this->projections->findMatching(
            documentId: $snapshot->documentId,
            tenantId: $tenantColumn,
            generation: $marker->generation,
            position: $marker->position,
        );

        $summary ??= $this->projector->buildProjectionSummary($snapshot->content->toArray());

        // Post-read ACL re-check (TOCTOU guard).
        $this->authorizeView($context, $nodeId);

        $filteredOutline = $this->projector->filterOutlineForRole($summary['outline'], $role);

        $response = [
            'node_id' => $nodeId,
            'document_id' => $snapshot->documentId,
            'role' => $role,
            'marker' => $marker->toArray(),
            'etag' => $marker->etag($nodeId),
            'slide_count' => $role === 'audience' ? count($filteredOutline) : $summary['slide_count'],
            'slides' => $filteredOutline,
        ];

        if ($role === 'presenter') {
            $response['hidden_slide_count'] = $summary['hidden_slide_count'];
            $response['notes_index_text'] = $summary['notes_index_text'];
        }

        return $response;
    }

    /**
     * @return array<string, mixed>
     */
    public function commit(DriveContext $context, string $nodeId, SlidesCommandInput $command): array
    {
        if (!config()->boolean('vaulter-slides.commands', true)) {
            throw new SlidesProblem(SlidesErrorCode::CommandsDisabled, 'Presentation command execution is disabled.');
        }

        if (!$this->editAccess->canEdit($context, $nodeId)) {
            throw new SlidesProblem(SlidesErrorCode::ResourceUnavailable, 'Presentation is unavailable or not editable.');
        }

        $parsedTag = StrongEtag::parse($command->ifMatch, $nodeId);
        if ($parsedTag === null) {
            throw new SlidesProblem(SlidesErrorCode::PreconditionFailed, 'If-Match header does not match presentation ETag format.');
        }

        $limits = SlidesLimits::fromConfig();

        try {
            /** @var array<string, mixed> $outcome */
            $outcome = $this->mutations->run($context, $nodeId, function (LockedDocumentMutation $locked) use ($context, $nodeId, $command, $parsedTag, $limits): array {
                $state = $locked->snapshot();
                if ($state->type !== PresentationDocumentType::KEY) {
                    throw new SlidesProblem(SlidesErrorCode::ResourceUnavailable, 'Resource is not a presentation document.');
                }

                $db = $locked->connection();
                $table = $this->schema->table('slides_commands');
                $scope = $this->commandScope($context, $state->documentId, $command->commandId);

                $existing = $db->table($table)->where($scope)->lockForUpdate()->first();
                if ($existing instanceof stdClass) {
                    $storedFingerprint = is_string($existing->fingerprint ?? null) ? $existing->fingerprint : '';
                    if (!hash_equals($storedFingerprint, $command->fingerprint)) {
                        throw new SlidesProblem(
                            SlidesErrorCode::IdempotencyPayloadMismatch,
                            'Idempotency key was already used with a different command payload.',
                        );
                    }

                    return $this->formatCommandRow($existing, $nodeId, $state->content->contentHash());
                }

                if ($command->expectedGeneration !== null && $command->expectedGeneration !== $state->generation) {
                    throw new SlidesProblem(
                        SlidesErrorCode::VersionConflict,
                        'Presentation generation has changed.',
                        ['expected_generation' => $command->expectedGeneration, 'actual_generation' => $state->generation],
                    );
                }

                if ($parsedTag['generation'] !== $state->generation || $parsedTag['position'] !== $state->position) {
                    throw new SlidesProblem(
                        SlidesErrorCode::PreconditionFailed,
                        'Presentation ETag precondition failed; reload the latest version and retry.',
                        ['actual_generation' => $state->generation, 'actual_position' => $state->position],
                    );
                }

                $rowId = Str::uuid7()->toString();
                $now = SlidesClock::nowExpr($db);
                $replayUntil = SlidesClock::offsetTimestamp($db, $limits->replaySeconds);
                $intentJson = CanonicalJson::encode((object) [
                    'node_id' => $nodeId,
                    'command_id' => $command->commandId,
                    'expected_generation' => $command->expectedGeneration,
                    'if_match' => $command->ifMatch,
                    'operation' => $command->operation,
                ]);

                try {
                    $applied = $this->applier->apply(
                        deck: $state->content->toArray(),
                        operation: $command->operation,
                        nextPosition: $state->position + 1,
                    );
                } catch (SlidesProblem $problem) {
                    $db->table($table)->insert($scope + [
                        'id' => $rowId,
                        'fingerprint' => $command->fingerprint,
                        'generation' => $state->generation,
                        'base_position' => $state->position,
                        'state' => 'rejected',
                        'intent' => $intentJson,
                        'receipt_id' => null,
                        'committed_position' => null,
                        'error_code' => $problem->errorCode->value,
                        'evidence' => null,
                        'replay_until' => $replayUntil,
                        'created_at' => $now,
                        'updated_at' => $now,
                    ]);

                    throw $problem;
                }

                $nextState = $locked->replace($applied['deck'], $state->position);
                $receiptId = Str::uuid7()->toString();
                $nextMarker = new SlidesMarker($nextState->generation, $nextState->position, $applied['deck']->contentHash());

                $evidence = [
                    'inverse' => $applied['inverse'],
                    'sha256' => $nextMarker->sha256,
                ];
                $evidenceJson = json_encode($evidence, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_THROW_ON_ERROR);

                $db->table($table)->insert($scope + [
                    'id' => $rowId,
                    'fingerprint' => $command->fingerprint,
                    'generation' => $nextState->generation,
                    'base_position' => $state->position,
                    'state' => 'committed',
                    'intent' => $intentJson,
                    'receipt_id' => $receiptId,
                    'committed_position' => $nextState->position,
                    'error_code' => null,
                    'evidence' => $evidenceJson,
                    'replay_until' => $replayUntil,
                    'created_at' => $now,
                    'updated_at' => $now,
                ]);

                $this->projections->upsert(
                    db: $db,
                    documentId: $nextState->documentId,
                    tenantId: HostKeyIdentity::column($context->operation->tenant->id),
                    generation: $nextState->generation,
                    position: $nextState->position,
                    deck: $applied['deck']->toArray(),
                );

                return [
                    'state' => 'committed',
                    'command_id' => $command->commandId,
                    'receipt_id' => $receiptId,
                    'marker' => $nextMarker->toArray(),
                    'etag' => $nextMarker->etag($nodeId),
                    'inverse' => $applied['inverse'],
                    'deck' => $this->projector->projectForRole($applied['deck']->toArray(), 'presenter'),
                ];
            });
        } catch (NodeNotFoundException) {
            throw new SlidesProblem(SlidesErrorCode::ResourceUnavailable, 'Presentation is unavailable.');
        }

        return $outcome;
    }

    /**
     * @return array<string, mixed>
     */
    public function commandStatus(DriveContext $context, string $nodeId, string $commandId): array
    {
        $snapshot = $this->loadPresentation($context, $nodeId);
        $scope = $this->commandScope($context, $snapshot->documentId, $commandId);

        $row = $this->schema->dbConnection()
            ->table($this->schema->table('slides_commands'))
            ->where($scope)
            ->first();

        // Post-read ACL re-check.
        $this->authorizeView($context, $nodeId);

        if (!$row instanceof stdClass) {
            throw new SlidesProblem(SlidesErrorCode::ResourceUnavailable, 'Command record not found.');
        }

        return $this->formatCommandRow($row, $nodeId, $snapshot->content->contentHash());
    }

    /**
     * @param  array<string, mixed>|null $initialDeck
     * @return array<string, mixed>
     */
    private function resolveInitialDeck(
        string $name,
        ?array $initialDeck,
        ?string $templateNodeId,
        ?DriveContext $templateContext,
    ): array {
        if ($templateNodeId !== null && $templateContext !== null) {
            $templateSnapshot = $this->loadPresentation($templateContext, $templateNodeId);
            $this->authorizeView($templateContext, $templateNodeId);
            $deck = $templateSnapshot->content->toArray();
            $deck['deckId'] = 'deck-'.Str::uuid7()->toString();
            $deck['revision'] = 'rev-1';
            $deck['title'] = $name;

            return $deck;
        }

        if ($initialDeck !== null) {
            $deck = $initialDeck;
            if (!is_string($deck['deckId'] ?? null) || trim($deck['deckId']) === '') {
                $deck['deckId'] = 'deck-'.Str::uuid7()->toString();
            }
            if (!is_string($deck['revision'] ?? null) || trim($deck['revision']) === '') {
                $deck['revision'] = 'rev-1';
            }
            if (!is_string($deck['title'] ?? null) || trim($deck['title']) === '') {
                $deck['title'] = $name;
            }
            if (!is_string($deck['sourceFormat'] ?? null)) {
                $deck['sourceFormat'] = 'pptx';
            }
            if (!array_key_exists('slideWidth', $deck)) {
                $deck['slideWidth'] = 1280;
            }
            if (!array_key_exists('slideHeight', $deck)) {
                $deck['slideHeight'] = 720;
            }

            return $deck;
        }

        return DeckCodec::blank($name)->toArray();
    }

    private function loadPresentation(DriveContext $context, string $nodeId): DocumentSnapshot
    {
        try {
            $snapshot = $this->documents->forContext($context)->content($nodeId);
        } catch (NodeNotFoundException|NotADocumentException|PermissionDeniedException|ProfileRestrictionException|StorageNotFoundException) {
            throw new SlidesProblem(SlidesErrorCode::ResourceUnavailable, 'Presentation is unavailable.');
        }

        if ($snapshot->type !== PresentationDocumentType::KEY) {
            throw new SlidesProblem(SlidesErrorCode::ResourceUnavailable, 'Resource is not a presentation document.');
        }

        return $snapshot;
    }

    private function authorizeView(DriveContext $context, string $nodeId): void
    {
        $actor = $context->actor->authorizable();
        if ($actor === null) {
            throw new SlidesProblem(SlidesErrorCode::ResourceUnavailable, 'Presentation is unavailable.');
        }

        try {
            $this->vaulter->drive($context->drive)->actingAs($actor)->nodes()->find($nodeId);
        } catch (NodeNotFoundException|PermissionDeniedException|ProfileRestrictionException|StorageNotFoundException) {
            throw new SlidesProblem(SlidesErrorCode::ResourceUnavailable, 'Presentation is unavailable.');
        }
    }

    /**
     * @return array{tenant_id: int|string, document_id: string, subject_type: string, subject_id: int|string, command_id: string}
     */
    private function commandScope(DriveContext $context, string $documentId, string $commandId): array
    {
        $ref = $context->actor->ref();

        return [
            'tenant_id' => HostKeyIdentity::column($context->operation->tenant->id),
            'document_id' => $documentId,
            'subject_type' => $ref->type ?? 'anonymous',
            'subject_id' => HostKeyIdentity::column($ref->id),
            'command_id' => $commandId,
        ];
    }

    /**
     * @return array<string, mixed>
     */
    private function formatCommandRow(stdClass $row, string $nodeId, string $fallbackSha256): array
    {
        $state = is_string($row->state ?? null) ? $row->state : 'running';
        $generation = is_numeric($row->generation ?? null) ? (int) $row->generation : 0;
        $committedPosition = is_numeric($row->committed_position ?? null) ? (int) $row->committed_position : null;
        $commandId = is_string($row->command_id ?? null) ? $row->command_id : '';

        $evidenceRaw = is_string($row->evidence ?? null) ? $row->evidence : null;
        /** @var array<string, mixed> $evidence */
        $evidence = $evidenceRaw !== null && $evidenceRaw !== ''
            ? (is_array($decoded = json_decode($evidenceRaw, true, 64, JSON_THROW_ON_ERROR)) ? $decoded : [])
            : [];

        $result = [
            'state' => $state,
            'command_id' => $commandId,
            'receipt_id' => is_string($row->receipt_id ?? null) ? $row->receipt_id : null,
        ];

        if ($state === 'committed' && $committedPosition !== null) {
            $sha = is_string($evidence['sha256'] ?? null) ? $evidence['sha256'] : $fallbackSha256;
            $marker = new SlidesMarker($generation, $committedPosition, $sha);
            $result['marker'] = $marker->toArray();
            $result['etag'] = $marker->etag($nodeId);
            if (is_array($evidence['inverse'] ?? null)) {
                $result['inverse'] = $evidence['inverse'];
            }
        } elseif ($state === 'rejected') {
            $result['error_code'] = is_string($row->error_code ?? null) ? $row->error_code : SlidesErrorCode::InvalidCommand->value;
        }

        return $result;
    }

    private static function marker(DocumentSnapshot $snapshot): SlidesMarker
    {
        return new SlidesMarker(
            generation: $snapshot->epoch,
            position: $snapshot->stateVersion,
            sha256: $snapshot->content->contentHash(),
        );
    }
}
