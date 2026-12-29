<?php

declare(strict_types=1);

namespace Vaulter\Slides\Http;

use Packman\Attributes\Api;
use Vaulter\Contracts\Routing\RouteLabelSource;

#[Api(since: '1.0')]
final readonly class SlidesRouteLabelSource implements RouteLabelSource
{
    /** @return array<string, string> */
    public function operations(): array
    {
        return [
            'vaulter.slides.v1.create' => 'slides_create',
            'vaulter.slides.v1.show' => 'slides_read',
            'vaulter.slides.v1.outline' => 'slides_outline',
            'vaulter.slides.v1.commands.commit' => 'slides_command_commit',
            'vaulter.slides.v1.commands.status' => 'slides_command_status',
            'vaulter.slides.v1.exports.store' => 'slides_export_create',
            'vaulter.slides.v1.exports.show' => 'slides_export_status',
            'vaulter.slides.v1.exports.download' => 'slides_export_download',
        ];
    }

    /** @return list<array{methods: list<string>, pattern: string, operation: string}> */
    public function operationPaths(): array
    {
        return [
            ['methods' => ['POST'], 'pattern' => 'drives/{id}/presentations', 'operation' => 'slides_create'],
            ['methods' => ['GET'], 'pattern' => 'presentations/{id}', 'operation' => 'slides_read'],
            ['methods' => ['GET'], 'pattern' => 'presentations/{id}/outline', 'operation' => 'slides_outline'],
            ['methods' => ['POST'], 'pattern' => 'presentations/{id}/commands', 'operation' => 'slides_command_commit'],
            ['methods' => ['GET'], 'pattern' => 'presentations/{id}/commands/{id}', 'operation' => 'slides_command_status'],
            ['methods' => ['POST'], 'pattern' => 'presentations/{id}/exports', 'operation' => 'slides_export_create'],
            ['methods' => ['GET'], 'pattern' => 'presentations/{id}/exports/{id}', 'operation' => 'slides_export_status'],
            ['methods' => ['GET'], 'pattern' => 'presentations/{id}/exports/{id}/download', 'operation' => 'slides_export_download'],
        ];
    }

    /** @return array<string, string> */
    public function throttled(): array
    {
        return [
            'vaulter.slides.v1.create' => 'slides.create',
            'vaulter.slides.v1.commands.commit' => 'slides.commands.commit',
            'vaulter.slides.v1.exports.store' => 'slides.exports.create',
            'vaulter.slides.v1.exports.download' => 'slides.exports.download',
        ];
    }
}
