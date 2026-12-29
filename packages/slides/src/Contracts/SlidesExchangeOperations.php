<?php

declare(strict_types=1);

namespace Vaulter\Slides\Contracts;

use Packman\Attributes\Api;
use Vaulter\Drive\Operations\DriveContext;

#[Api(since: '1.0')]
interface SlidesExchangeOperations
{
    /**
     * Create or replay an idempotent presentation export job (`export_pptx` or `export_static_copy`).
     *
     * @param  array<string, mixed>                            $options
     * @return array{created: bool, job: array<string, mixed>}
     */
    public function createExport(
        DriveContext $context,
        string $nodeId,
        string $kind,
        string $requestKey,
        array $options = [],
    ): array;

    /**
     * Retrieve status and diagnostics for an export job.
     *
     * @return array<string, mixed>
     */
    public function status(DriveContext $context, string $nodeId, string $jobId): array;

    /**
     * Open a download stream for a completed export job's persisted media blob.
     *
     * @return array{stream: resource, mime: string, filename: string, sha256: string}
     */
    public function download(DriveContext $context, string $nodeId, string $jobId): array;
}
