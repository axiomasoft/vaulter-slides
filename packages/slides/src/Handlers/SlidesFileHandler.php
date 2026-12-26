<?php

declare(strict_types=1);

namespace Vaulter\Slides\Handlers;

use Packman\Attributes\Api;
use Vaulter\Drive\Contracts\Handlers\FileHandler;
use Vaulter\Drive\ValueObjects\Handlers\ContentCapabilities;
use Vaulter\Drive\ValueObjects\Handlers\FileDescriptor;
use Vaulter\Drive\ValueObjects\Handlers\ViewerDescriptor;

#[Api(since: '1.0')]
final readonly class SlidesFileHandler implements FileHandler
{
    public const string KEY = 'vaulter/slides';

    public const int PRIORITY = 100;

    public const string PPTX_MIME = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';

    public const string PPT_MIME = 'application/vnd.ms-powerpoint';

    public function key(): string
    {
        return self::KEY;
    }

    /** @return list<string> */
    public function mimeTypes(): array
    {
        return [
            self::PPTX_MIME,
            self::PPT_MIME,
        ];
    }

    /** @return list<string> */
    public function extensions(): array
    {
        return ['pptx', 'ppt'];
    }

    public function priority(): int
    {
        return self::PRIORITY;
    }

    public function capabilities(FileDescriptor $file): ContentCapabilities
    {
        $isLegacyPpt = $this->isLegacyPpt($file);

        return new ContentCapabilities(
            editable: !$isLegacyPpt,
            previewable: true,
            downloadable: true,
            thumbnailable: false,
            collaborative: false,
        );
    }

    public function viewer(FileDescriptor $file): ViewerDescriptor
    {
        $isLegacyPpt = $this->isLegacyPpt($file);

        return new ViewerDescriptor(
            key: self::KEY,
            props: [
                'format' => $isLegacyPpt ? 'ppt' : 'pptx',
                'requires_copy_conversion' => $isLegacyPpt,
                'fallback_action' => 'download-original',
            ],
        );
    }

    private function isLegacyPpt(FileDescriptor $file): bool
    {
        $mime = $file->canonicalMime();
        if ($mime === self::PPT_MIME) {
            return true;
        }

        return $mime === null && $file->normalizedExtension() === 'ppt';
    }
}
