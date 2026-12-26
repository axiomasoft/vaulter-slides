<?php

declare(strict_types=1);

use Vaulter\Contracts\Routing\RouteLabelSource;
use Vaulter\Documents\Contracts\RequiresCommandWrite;
use Vaulter\Documents\DocumentsManager;
use Vaulter\Drive\Enums\Handlers\Capability;
use Vaulter\Drive\Facades\Vaulter;
use Vaulter\Drive\ValueObjects\Handlers\FileDescriptor;
use Vaulter\Kernel;
use Vaulter\Slides\Handlers\SlidesFileHandler;
use Vaulter\Slides\Http\SlidesRouteLabelSource;
use Vaulter\Slides\Schema\SlidesSchema;
use Vaulter\Slides\Types\PresentationDocumentType;

it('registers SlidesModule with Vaulter kernel, document type, file handler, schema, and route labels', function (): void {
    $kernel = app(Kernel::class);
    expect($kernel->isValid())->toBeTrue();

    $types = app(DocumentsManager::class)->types();
    $docType = $types->get(PresentationDocumentType::KEY);
    expect($docType)->toBeInstanceOf(PresentationDocumentType::class)
        ->and($docType)->toBeInstanceOf(RequiresCommandWrite::class)
        ->and($docType->schemaVersion())->toBe(1)
        ->and($docType->viewer()->key)->toBe('vaulter/slides');

    $pptxHandler = Vaulter::handlers()->resolve(
        FileDescriptor::make(
            nodeId: 'node-1',
            filename: 'roadmap.pptx',
            detectedMime: SlidesFileHandler::PPTX_MIME,
        ),
        Capability::Edit,
    );
    expect($pptxHandler)->toBeInstanceOf(SlidesFileHandler::class)
        ->and($pptxHandler->key())->toBe('vaulter/slides');

    $pptHandler = Vaulter::handlers()->resolve(
        FileDescriptor::make(
            nodeId: 'node-2',
            filename: 'legacy.ppt',
            detectedMime: SlidesFileHandler::PPT_MIME,
        ),
        Capability::Preview,
    );
    expect($pptHandler)->toBeInstanceOf(SlidesFileHandler::class)
        ->and($pptHandler->capabilities(FileDescriptor::make('node-2', 'legacy.ppt', detectedMime: SlidesFileHandler::PPT_MIME))->editable)->toBeFalse();

    $labelSources = $kernel->extensions()->resolve(RouteLabelSource::class);
    $hasSlidesLabels = false;
    foreach ($labelSources as $source) {
        if ($source instanceof SlidesRouteLabelSource) {
            $hasSlidesLabels = true;
        }
    }
    expect($hasSlidesLabels)->toBeTrue();

    $schema = app(SlidesSchema::class);
    expect($schema->entities())->toBe([
        'slides_commands',
        'slides_projections',
        'slides_exchange_jobs',
    ]);
});
