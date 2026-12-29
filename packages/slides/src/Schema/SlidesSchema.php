<?php

declare(strict_types=1);

namespace Vaulter\Slides\Schema;

use InvalidArgumentException;
use LogicException;
use RuntimeException;
use Vaulter\Schema\HostKeyColumns;
use Vaulter\Schema\ModuleSchema;
use Vaulter\Schema\SchemaHelpers;
use Vaulter\Schema\ValueObjects\KeyColumnExpectation;

final readonly class SlidesSchema implements ModuleSchema
{
    public function __construct(private SchemaHelpers $schema) {}

    /** @return list<string> */
    public function entities(): array
    {
        return [
            'slides_commands',
            'slides_projections',
            'slides_exchange_jobs',
        ];
    }

    /** @return list<KeyColumnExpectation> */
    public function keyColumns(): array
    {
        return [
            new KeyColumnExpectation('slides_commands', 'tenant_id', 'HK'),
            new KeyColumnExpectation('slides_commands', 'subject_id', 'HK'),
            new KeyColumnExpectation('slides_commands', 'document_id', 'REF'),
            new KeyColumnExpectation('slides_projections', 'document_id', 'REF'),
            new KeyColumnExpectation('slides_projections', 'tenant_id', 'HK'),
            new KeyColumnExpectation('slides_exchange_jobs', 'tenant_id', 'HK'),
            new KeyColumnExpectation('slides_exchange_jobs', 'subject_id', 'HK'),
            new KeyColumnExpectation('slides_exchange_jobs', 'document_id', 'REF'),
            new KeyColumnExpectation('slides_exchange_jobs', 'source_blob_id', 'REF'),
            new KeyColumnExpectation('slides_exchange_jobs', 'output_blob_id', 'REF'),
        ];
    }

    public function create(string $entity): void
    {
        if (!in_array($entity, $this->entities(), true)) {
            throw new InvalidArgumentException('Unknown Slides table '.$entity);
        }

        $db = $this->schema->dbConnection();
        $rawSql = file_get_contents(dirname(__DIR__, 2).'/database/sql/'.$entity.'.sql');
        if ($rawSql === false) {
            throw new RuntimeException('Missing Slides SQL definition '.$entity);
        }

        $sql = $rawSql;
        $driver = $db->getDriverName();
        if ($driver === 'pgsql') {
            $db->statement("SET LOCAL lock_timeout = '2s'");
            $db->statement("SET LOCAL statement_timeout = '15s'");
            foreach ([
                'document_id' => 'documents',
                'source_blob_id' => 'blobs',
                'output_blob_id' => 'blobs',
            ] as $field => $owner) {
                if (str_contains($sql, $field.' uuid')) {
                    /** @var object{type?: mixed}|null $column */
                    $column = $db->selectOne(
                        'SELECT format_type(atttypid, atttypmod) AS type FROM pg_attribute WHERE attrelid = to_regclass(?) AND attname = ?',
                        [$this->schema->table($owner), 'id'],
                    );
                    $type = $column !== null && isset($column->type) && is_string($column->type) ? $column->type : '';
                    if (preg_match('/^(?:uuid|bigint|character(?: varying)?\(\d+\))$/D', $type) !== 1) {
                        throw new LogicException('Unsupported Vaulter owner key type '.$type);
                    }
                    $sql = str_replace($field.' uuid', $field.' '.$type, $sql);
                }
            }
            $hostKeyType = HostKeyColumns::sqlType('pgsql');
            foreach (['tenant_id', 'subject_id'] as $hostField) {
                $sql = str_replace($hostField.' varchar(64)', $hostField.' '.$hostKeyType, $sql);
            }
        } elseif ($driver === 'sqlite') {
            $sql = str_replace(
                [' DEFAULT uuidv7()', 'DEFAULT now()', 'octet_length(', "fingerprint ~ '^[0-9a-f]{64}$'"],
                ['', 'DEFAULT CURRENT_TIMESTAMP', 'length(', "length(fingerprint) = 64 AND fingerprint NOT GLOB '*[^0-9a-f]*'"],
                $sql,
            );
        } else {
            throw new LogicException('Slides requires PostgreSQL or SQLite.');
        }

        $replaced = preg_replace_callback(
            '/\bv_(\w+)/',
            fn (array $match): string => $this->schema->table($match[1]),
            $sql,
        );
        $sql = is_string($replaced) ? $replaced : $sql;

        foreach (array_filter(array_map(trim(...), explode(';', $sql)), static fn (string $statement): bool => $statement !== '') as $statement) {
            $db->statement($statement);
        }
    }

    public function drop(string $entity): void
    {
        $this->schema->schemaConnection()->dropIfExists($this->schema->table($entity));
    }
}
