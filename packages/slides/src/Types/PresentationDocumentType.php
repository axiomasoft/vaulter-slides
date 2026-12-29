<?php

declare(strict_types=1);

namespace Vaulter\Slides\Types;

use Packman\Attributes\Api;
use Vaulter\Documents\Contracts\DocumentCodec;
use Vaulter\Documents\Contracts\DocumentContent;
use Vaulter\Documents\Contracts\DocumentType;
use Vaulter\Documents\Contracts\RequiresCommandWrite;
use Vaulter\Documents\Data\Types\DocumentFeatures;
use Vaulter\Documents\Data\Types\DocumentViewer;
use Vaulter\Slides\Content\DeckCodec;

#[Api(since: '1.0')]
final readonly class PresentationDocumentType implements DocumentType, RequiresCommandWrite
{
    public const string KEY = 'vaulter/slides';

    public const int SCHEMA_VERSION = 1;

    public function __construct(private DeckCodec $deckCodec) {}

    public function key(): string
    {
        return self::KEY;
    }

    public function label(): string
    {
        return 'Presentation';
    }

    public function schemaVersion(): int
    {
        return self::SCHEMA_VERSION;
    }

    public function codec(): DocumentCodec
    {
        return $this->deckCodec;
    }

    public function defaultContent(): DocumentContent
    {
        return DeckCodec::blank();
    }

    public function viewer(): DocumentViewer
    {
        return new DocumentViewer(key: self::KEY);
    }

    public function features(): DocumentFeatures
    {
        return new DocumentFeatures(
            editable: true,
            previewable: true,
            thumbnailable: false,
            downloadable: true,
        );
    }
}
