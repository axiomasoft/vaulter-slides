<?php

declare(strict_types=1);

namespace Vaulter\Slides\Projections;

use Illuminate\Database\Connection;
use Packman\Attributes\Api;
use stdClass;
use Vaulter\Schema\SchemaHelpers;
use Vaulter\Slides\Content\DeckProjector;
use Vaulter\Slides\Support\SlidesClock;

#[Api(since: '1.0')]
final readonly class SlidesProjectionStore
{
    public function __construct(
        private SchemaHelpers $schema,
        private DeckProjector $projector,
    ) {}

    /**
     * Atomically upserts the search/AI outline and notes index projection on the active transaction connection.
     *
     * @param  array<string, mixed>                                                                                            $deck
     * @return array{slide_count: int, hidden_slide_count: int, outline: list<array<string, mixed>>, notes_index_text: string}
     */
    public function upsert(
        Connection $db,
        string $documentId,
        int|string $tenantId,
        int $generation,
        int $position,
        array $deck,
    ): array {
        $summary = $this->projector->buildProjectionSummary($deck);
        $table = $this->schema->table('slides_projections');
        $outlineJson = json_encode($summary['outline'], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_THROW_ON_ERROR);
        $now = SlidesClock::nowExpr($db);

        $existing = $db->table($table)->where('document_id', $documentId)->lockForUpdate()->first(['document_id']);
        $payload = [
            'tenant_id' => $tenantId,
            'generation' => $generation,
            'position' => $position,
            'slide_count' => $summary['slide_count'],
            'hidden_slide_count' => $summary['hidden_slide_count'],
            'outline_json' => $outlineJson,
            'notes_index_text' => $summary['notes_index_text'],
            'updated_at' => $now,
        ];

        if ($existing instanceof stdClass) {
            $db->table($table)->where('document_id', $documentId)->update($payload);
        } else {
            $db->table($table)->insert(['document_id' => $documentId] + $payload);
        }

        return $summary;
    }

    /**
     * Reads the tenant-scoped projection row if it matches the document's current `(generation, position)`.
     *
     * @return array{slide_count: int, hidden_slide_count: int, outline: list<array<string, mixed>>, notes_index_text: string}|null
     */
    public function findMatching(string $documentId, int|string $tenantId, int $generation, int $position): ?array
    {
        $row = $this->schema->dbConnection()
            ->table($this->schema->table('slides_projections'))
            ->where('tenant_id', $tenantId)
            ->where('document_id', $documentId)
            ->where('generation', $generation)
            ->where('position', $position)
            ->first([
                'slide_count',
                'hidden_slide_count',
                'outline_json',
                'notes_index_text',
            ]);

        if (!$row instanceof stdClass) {
            return null;
        }

        $outlineRaw = is_string($row->outline_json ?? null) ? $row->outline_json : '[]';
        $decoded = json_decode($outlineRaw, true, 64, JSON_THROW_ON_ERROR);
        /** @var list<array<string, mixed>> $outline */
        $outline = is_array($decoded) && array_is_list($decoded) ? $decoded : [];

        return [
            'slide_count' => is_numeric($row->slide_count ?? null) ? (int) $row->slide_count : count($outline),
            'hidden_slide_count' => is_numeric($row->hidden_slide_count ?? null) ? (int) $row->hidden_slide_count : 0,
            'outline' => $outline,
            'notes_index_text' => is_string($row->notes_index_text ?? null) ? $row->notes_index_text : '',
        ];
    }
}
