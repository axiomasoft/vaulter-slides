<?php

declare(strict_types=1);

namespace Vaulter\Slides\Operations;

use Illuminate\Database\Connection;
use Illuminate\Support\Str;
use Packman\Attributes\Api;
use stdClass;
use Vaulter\Database\VaulterDatabase;
use Vaulter\Documents\Data\Snapshots\DocumentSnapshot;
use Vaulter\Documents\DocumentsManager;
use Vaulter\Documents\Exceptions\NotADocumentException;
use Vaulter\Drive\Enums\Access\Ability;
use Vaulter\Drive\Exceptions\Access\PermissionDeniedException;
use Vaulter\Drive\Exceptions\Nodes\NodeNotFoundException;
use Vaulter\Drive\Exceptions\Nodes\StorageNotFoundException;
use Vaulter\Drive\Exceptions\Profiles\ProfileRestrictionException;
use Vaulter\Drive\Operations\DriveContext;
use Vaulter\Drive\Vaulter;
use Vaulter\Media\Contracts\Cas\BlobPins;
use Vaulter\Media\Contracts\Cas\BlobStore;
use Vaulter\Media\Data\Snapshots\BlobSnapshot;
use Vaulter\Media\ValueObjects\Cas\BlobScope;
use Vaulter\Schema\SchemaHelpers;
use Vaulter\Slides\Configuration\SlidesLimits;
use Vaulter\Slides\Content\PptxArchiveBuilder;
use Vaulter\Slides\Contracts\SlidesExchangeOperations;
use Vaulter\Slides\Data\SlidesErrorCode;
use Vaulter\Slides\Data\SlidesProblem;
use Vaulter\Slides\Support\CanonicalJson;
use Vaulter\Slides\Support\HostKeyIdentity;
use Vaulter\Slides\Support\SlidesClock;
use Vaulter\Slides\Types\PresentationDocumentType;
use Vaulter\Support\CheckedStream;

#[Api(since: '1.0')]
final readonly class LaravelSlidesExchangeOperations implements SlidesExchangeOperations
{
    public const string SOURCE_PIN_OWNER = 'slides.exchange_source';

    public const string OUTPUT_PIN_OWNER = 'slides.exchange_output';

    private const array SUPPORTED_EXPORT_KINDS = ['export_pptx', 'export_static_copy'];

    public function __construct(
        private DocumentsManager $documents,
        private VaulterDatabase $database,
        private Vaulter $vaulter,
        private BlobStore $blobs,
        private BlobPins $pins,
        private SchemaHelpers $schema,
        private PptxArchiveBuilder $builder,
    ) {}

    /**
     * @param  array<string, mixed>                            $options
     * @return array{created: bool, job: array<string, mixed>}
     */
    public function createExport(
        DriveContext $context,
        string $nodeId,
        string $kind,
        string $requestKey,
        array $options = [],
    ): array {
        if (!in_array($kind, self::SUPPORTED_EXPORT_KINDS, true)) {
            throw new SlidesProblem(SlidesErrorCode::InvalidRequest, 'Export kind must be "export_pptx" or "export_static_copy".');
        }
        if (trim($requestKey) === '' || strlen($requestKey) > 255) {
            throw new SlidesProblem(SlidesErrorCode::InvalidRequest, 'request_key (or Idempotency-Key) must be 1 to 255 bytes.');
        }

        $role = $options['role'] ?? ($kind === 'export_static_copy' ? 'audience' : 'presenter');
        if (!is_string($role) || ($role !== 'presenter' && $role !== 'audience')) {
            throw new SlidesProblem(SlidesErrorCode::InvalidRequest, 'Export option role must be "presenter" or "audience".');
        }

        $this->authorizeDownload($context, $nodeId);
        $snapshot = $this->loadPresentation($context, $nodeId);
        // Post-read ACL re-check before generating export bytes.
        $this->authorizeDownload($context, $nodeId);

        $fingerprint = CanonicalJson::sha256([
            'kind' => $kind,
            'role' => $role,
        ]);

        $scope = $this->jobScope($context, $snapshot->documentId, $requestKey);
        $table = $this->schema->table('slides_exchange_jobs');

        $existing = $this->schema->dbConnection()->table($table)->where($scope)->first();
        if ($existing instanceof stdClass) {
            $storedFingerprint = is_string($existing->fingerprint ?? null) ? $existing->fingerprint : '';
            if (!hash_equals($storedFingerprint, $fingerprint)) {
                throw new SlidesProblem(
                    SlidesErrorCode::IdempotencyPayloadMismatch,
                    'Export request_key was already used with different export options.',
                );
            }

            return [
                'created' => false,
                'job' => $this->formatJobRow($existing),
            ];
        }

        $deck = $snapshot->content->toArray();
        $artifact = $kind === 'export_pptx'
            ? $this->builder->buildPptx($deck, $role)
            : $this->builder->buildStaticCopy($deck, $role);

        $blob = $this->commitBytesToMedia($context, $artifact['bytes']);
        $limits = SlidesLimits::fromConfig();

        /** @var array{created: bool, job: array<string, mixed>} $result */
        $result = $this->database->transaction(function (Connection $db) use (
            $table,
            $scope,
            $kind,
            $role,
            $fingerprint,
            $blob,
            $artifact,
            $limits,
            $snapshot,
        ): array {
            $locked = $db->table($table)->where($scope)->lockForUpdate()->first();
            if ($locked instanceof stdClass) {
                $storedFingerprint = is_string($locked->fingerprint ?? null) ? $locked->fingerprint : '';
                if (!hash_equals($storedFingerprint, $fingerprint)) {
                    throw new SlidesProblem(
                        SlidesErrorCode::IdempotencyPayloadMismatch,
                        'Export request_key was already used with different export options.',
                    );
                }

                return [
                    'created' => false,
                    'job' => $this->formatJobRow($locked),
                ];
            }

            $jobId = Str::uuid7()->toString();
            $now = SlidesClock::nowExpr($db);
            $keepUntil = SlidesClock::offsetTimestamp($db, $limits->exportKeepSeconds);
            $diagnostics = $artifact['diagnostics'] + [
                'mime' => $artifact['mime'],
                'extension' => $artifact['extension'],
                'size_bytes' => strlen($artifact['bytes']),
                'sha256' => $blob->sha256,
                'generation' => $snapshot->epoch,
                'position' => $snapshot->stateVersion,
                'role' => $role,
            ];
            $diagnosticsJson = json_encode($diagnostics, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_THROW_ON_ERROR);

            $db->table($table)->insert($scope + [
                'id' => $jobId,
                'kind' => $kind,
                'state' => 'succeeded',
                'fingerprint' => $fingerprint,
                'source_blob_id' => null,
                'output_blob_id' => $blob->id,
                'diagnostics_json' => $diagnosticsJson,
                'keep_until' => $keepUntil,
                'created_at' => $now,
                'updated_at' => $now,
            ]);

            $this->pins->pin($blob->id, self::OUTPUT_PIN_OWNER, $jobId);

            $inserted = $db->table($table)->where('id', $jobId)->first();

            return [
                'created' => true,
                'job' => $inserted instanceof stdClass ? $this->formatJobRow($inserted) : [
                    'id' => $jobId,
                    'kind' => $kind,
                    'state' => 'succeeded',
                    'request_key' => $scope['request_key'],
                    'output_blob_id' => $blob->id,
                    'diagnostics' => $diagnostics,
                ],
            ];
        });

        return $result;
    }

    /**
     * @return array<string, mixed>
     */
    public function status(DriveContext $context, string $nodeId, string $jobId): array
    {
        $snapshot = $this->loadPresentation($context, $nodeId);
        $tenantColumn = HostKeyIdentity::column($context->operation->tenant->id);

        $row = $this->schema->dbConnection()
            ->table($this->schema->table('slides_exchange_jobs'))
            ->where('id', $jobId)
            ->where('tenant_id', $tenantColumn)
            ->where('document_id', $snapshot->documentId)
            ->first();

        // Post-read ACL re-check.
        $this->authorizeView($context, $nodeId);

        if (!$row instanceof stdClass) {
            throw new SlidesProblem(SlidesErrorCode::ResourceUnavailable, 'Export job not found.');
        }

        return $this->formatJobRow($row);
    }

    /**
     * @return array{stream: resource, mime: string, filename: string, sha256: string}
     */
    public function download(DriveContext $context, string $nodeId, string $jobId): array
    {
        $this->authorizeDownload($context, $nodeId);
        $snapshot = $this->loadPresentation($context, $nodeId);
        $tenantColumn = HostKeyIdentity::column($context->operation->tenant->id);

        $row = $this->schema->dbConnection()
            ->table($this->schema->table('slides_exchange_jobs'))
            ->where('id', $jobId)
            ->where('tenant_id', $tenantColumn)
            ->where('document_id', $snapshot->documentId)
            ->first();

        // Post-read ACL re-check before streaming blob bytes.
        $this->authorizeDownload($context, $nodeId);

        if (!$row instanceof stdClass || ($row->state ?? null) !== 'succeeded') {
            throw new SlidesProblem(SlidesErrorCode::ResourceUnavailable, 'Export output is unavailable.');
        }

        $blobId = is_int($row->output_blob_id ?? null)
            ? (string) $row->output_blob_id
            : (is_string($row->output_blob_id ?? null) ? $row->output_blob_id : '');
        if ($blobId === '') {
            throw new SlidesProblem(SlidesErrorCode::ResourceUnavailable, 'Export output blob is unavailable.');
        }

        $stream = $this->blobs->read($blobId);
        if (!is_resource($stream)) {
            throw new SlidesProblem(SlidesErrorCode::ExportFailed, 'Export blob bytes could not be opened.');
        }

        $diagnostics = $this->decodeDiagnostics($row->diagnostics_json ?? null);
        $mime = is_string($diagnostics['mime'] ?? null) ? $diagnostics['mime'] : 'application/octet-stream';
        $extension = is_string($diagnostics['extension'] ?? null) ? $diagnostics['extension'] : 'bin';
        $sha256 = is_string($diagnostics['sha256'] ?? null) ? $diagnostics['sha256'] : '';
        $safeBase = preg_replace('/[^A-Za-z0-9._-]+/', '-', $nodeId);
        $filename = (is_string($safeBase) && $safeBase !== '' ? $safeBase : 'presentation').'.'.$extension;

        return [
            'stream' => $stream,
            'mime' => $mime,
            'filename' => $filename,
            'sha256' => $sha256,
        ];
    }

    private function commitBytesToMedia(DriveContext $context, string $bytes): BlobSnapshot
    {
        $stream = fopen('php://temp', 'w+b');
        if (!is_resource($stream)) {
            throw new SlidesProblem(SlidesErrorCode::ExportFailed, 'Unable to open temporary stream for export blob.');
        }

        try {
            if (fwrite($stream, $bytes) !== strlen($bytes) || !fflush($stream) || !rewind($stream)) {
                throw new SlidesProblem(SlidesErrorCode::ExportFailed, 'Unable to buffer export bytes.');
            }
            $scope = BlobScope::forUpload(
                dedupScope: 'tenant',
                tenantId: $context->operation->tenant->id,
                storageId: $context->operation->scope->id,
            );
            $blob = $this->blobs->commit($stream, $scope);
            CheckedStream::closeWrite($stream, 'slides-export');
            $stream = null;

            return $blob;
        } finally {
            if (is_resource($stream)) {
                fclose($stream);
            }
        }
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

    private function authorizeDownload(DriveContext $context, string $nodeId): void
    {
        $actor = $context->actor->authorizable();
        if ($actor === null) {
            throw new SlidesProblem(SlidesErrorCode::ResourceUnavailable, 'Presentation is unavailable.');
        }

        try {
            $flags = $this->vaulter->drive($context->drive)->actingAs($actor)->nodes()->abilities($nodeId)->flags;
        } catch (NodeNotFoundException|PermissionDeniedException|ProfileRestrictionException|StorageNotFoundException) {
            throw new SlidesProblem(SlidesErrorCode::ResourceUnavailable, 'Presentation is unavailable.');
        }

        if (($flags[Ability::Download->value] ?? false) !== true) {
            throw new SlidesProblem(SlidesErrorCode::ResourceUnavailable, 'Presentation download is not permitted.');
        }
    }

    /**
     * @return array{tenant_id: int|string, document_id: string, subject_type: string, subject_id: int|string, request_key: string}
     */
    private function jobScope(DriveContext $context, string $documentId, string $requestKey): array
    {
        $ref = $context->actor->ref();

        return [
            'tenant_id' => HostKeyIdentity::column($context->operation->tenant->id),
            'document_id' => $documentId,
            'subject_type' => $ref->type ?? 'anonymous',
            'subject_id' => HostKeyIdentity::column($ref->id),
            'request_key' => $requestKey,
        ];
    }

    /**
     * @return array<string, mixed>
     */
    private function formatJobRow(stdClass $row): array
    {
        return [
            'id' => is_string($row->id ?? null) ? $row->id : '',
            'kind' => is_string($row->kind ?? null) ? $row->kind : '',
            'state' => is_string($row->state ?? null) ? $row->state : 'failed',
            'request_key' => is_string($row->request_key ?? null) ? $row->request_key : '',
            'output_blob_id' => is_int($row->output_blob_id ?? null)
                ? (string) $row->output_blob_id
                : (is_string($row->output_blob_id ?? null) ? $row->output_blob_id : null),
            'diagnostics' => $this->decodeDiagnostics($row->diagnostics_json ?? null),
        ];
    }

    /**
     * @return array<string, mixed>
     */
    private function decodeDiagnostics(mixed $raw): array
    {
        if (!is_string($raw) || $raw === '') {
            return [];
        }
        $decoded = json_decode($raw, true, 64, JSON_THROW_ON_ERROR);

        /** @var array<string, mixed> $out */
        $out = is_array($decoded) ? $decoded : [];

        return $out;
    }
}
