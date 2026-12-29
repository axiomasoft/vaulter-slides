<?php

declare(strict_types=1);

namespace Vaulter\Slides\Console;

use Illuminate\Console\Command;
use Illuminate\Database\Connection;
use Override;
use Vaulter\Database\VaulterDatabase;
use Vaulter\Media\Contracts\Cas\BlobPins;
use Vaulter\Schema\SchemaHelpers;
use Vaulter\Slides\Configuration\SlidesLimits;
use Vaulter\Slides\Operations\LaravelSlidesExchangeOperations;
use Vaulter\Slides\Support\SlidesClock;

final class RecoverSlidesJobs extends Command
{
    #[Override]
    protected $signature = 'vaulter-slides:recover';

    #[Override]
    protected $description = 'Expire old presentation command receipts and reclaim stale or expired slide exchange jobs';

    public function handle(VaulterDatabase $database, SchemaHelpers $schema, BlobPins $pins): int
    {
        $commandsTable = $schema->table('slides_commands');
        $exchangeTable = $schema->table('slides_exchange_jobs');
        $staleSeconds = SlidesLimits::fromConfig()->staleRunningSeconds;

        $database->transaction(static function (Connection $db) use ($commandsTable, $exchangeTable, $pins, $staleSeconds): void {
            $now = SlidesClock::nowExpr($db);
            $staleCutoff = SlidesClock::offsetTimestamp($db, -$staleSeconds);

            // 1. Expire old committed/rejected command replay payloads past replay_until.
            $expiredCommandIds = $db->table($commandsTable)
                ->whereIn('state', ['committed', 'rejected'])
                ->where('replay_until', '<=', $now)
                ->orderBy('replay_until')
                ->limit(100)
                ->lockForUpdate()
                ->pluck('id')
                ->filter(is_string(...))
                ->values()
                ->all();

            if ($expiredCommandIds !== []) {
                $db->table($commandsTable)
                    ->whereIn('id', $expiredCommandIds)
                    ->update([
                        'state' => 'expired',
                        'intent' => null,
                        'evidence' => null,
                        'error_code' => null,
                        'updated_at' => $now,
                    ]);
            }

            // 2. Mark stale running commands rejected so they do not stay stuck indefinitely.
            $staleCommandIds = $db->table($commandsTable)
                ->where('state', 'running')
                ->where('updated_at', '<=', $staleCutoff)
                ->orderBy('updated_at')
                ->limit(100)
                ->lockForUpdate()
                ->pluck('id')
                ->filter(is_string(...))
                ->values()
                ->all();

            if ($staleCommandIds !== []) {
                $db->table($commandsTable)
                    ->whereIn('id', $staleCommandIds)
                    ->update([
                        'state' => 'rejected',
                        'error_code' => 'lease_expired',
                        'updated_at' => $now,
                    ]);
            }

            // 3. Reclaim stale running exchange jobs.
            $staleJobIds = $db->table($exchangeTable)
                ->whereIn('state', ['queued', 'running'])
                ->where('updated_at', '<=', $staleCutoff)
                ->orderBy('updated_at')
                ->limit(100)
                ->lockForUpdate()
                ->pluck('id')
                ->filter(is_string(...))
                ->values()
                ->all();

            if ($staleJobIds !== []) {
                $db->table($exchangeTable)
                    ->whereIn('id', $staleJobIds)
                    ->update([
                        'state' => 'failed',
                        'updated_at' => $now,
                    ]);
            }

            // 4. Delete expired exchange jobs and release their media blob pins atomically.
            $expiredJobs = $db->table($exchangeTable)
                ->whereIn('state', ['succeeded', 'failed'])
                ->where('keep_until', '<=', $now)
                ->orderBy('keep_until')
                ->limit(100)
                ->lockForUpdate()
                ->get(['id', 'source_blob_id', 'output_blob_id']);

            if ($expiredJobs->isNotEmpty()) {
                $deleteIds = [];
                foreach ($expiredJobs as $row) {
                    $jobId = is_string($row->id ?? null) ? $row->id : '';
                    if ($jobId === '') {
                        continue;
                    }
                    $sourceBlob = self::blobId($row->source_blob_id ?? null);
                    if ($sourceBlob !== null) {
                        $pins->unpin($sourceBlob, LaravelSlidesExchangeOperations::SOURCE_PIN_OWNER, $jobId);
                    }
                    $outputBlob = self::blobId($row->output_blob_id ?? null);
                    if ($outputBlob !== null) {
                        $pins->unpin($outputBlob, LaravelSlidesExchangeOperations::OUTPUT_PIN_OWNER, $jobId);
                    }
                    $deleteIds[] = $jobId;
                }
                if ($deleteIds !== []) {
                    $db->table($exchangeTable)->whereIn('id', $deleteIds)->delete();
                }
            }
        });

        return self::SUCCESS;
    }

    private static function blobId(mixed $value): ?string
    {
        if (is_int($value)) {
            return (string) $value;
        }

        return is_string($value) && $value !== '' ? $value : null;
    }
}
