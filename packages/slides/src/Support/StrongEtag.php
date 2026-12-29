<?php

declare(strict_types=1);

namespace Vaulter\Slides\Support;

final class StrongEtag
{
    public static function format(string $nodeId, int $generation, int $position): string
    {
        return '"'.$nodeId.'.'.$generation.'.'.$position.'"';
    }

    /**
     * Parses a strong ETag `"{node}.{generation}.{position}"` and returns `[generation, position]`,
     * or null when the format does not match the addressed node.
     *
     * @return array{generation: int, position: int}|null
     */
    public static function parse(?string $etag, string $nodeId): ?array
    {
        if ($etag === null || trim($etag) === '') {
            return null;
        }
        $candidate = trim($etag);
        $pattern = '/^"'.preg_quote($nodeId, '/').'\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)"$/D';
        if (preg_match($pattern, $candidate, $matches) !== 1) {
            return null;
        }

        return [
            'generation' => (int) $matches[1],
            'position' => (int) $matches[2],
        ];
    }
}
