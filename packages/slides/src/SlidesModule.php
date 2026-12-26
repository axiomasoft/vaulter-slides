<?php

declare(strict_types=1);

namespace Vaulter\Slides;

use Packman\Attributes\Api;
use Packman\Extensions\Concerns\Composition\ContributesToSlots;
use Packman\Extensions\Contracts\Composition\WithSlots;
use Packman\Extensions\Contracts\Persistence\WithSchema;
use Packman\Plugins\Contracts\Registry\ExtensionPlugin;
use Packman\Plugins\Data\Plugin\PluginManifest;
use Packman\Plugins\Laravel\PluginRegistrar;
use Vaulter\Contracts\Routing\RouteLabelSource;
use Vaulter\Documents\Contracts\DocumentType;
use Vaulter\Drive\Contracts\Handlers\FileHandler;
use Vaulter\Modules\Activation;
use Vaulter\Modules\ModuleId;
use Vaulter\Modules\PluginModuleSpec;
use Vaulter\Modules\WithModuleRuntime;
use Vaulter\Slides\Console\RecoverSlidesJobs;
use Vaulter\Slides\Handlers\SlidesFileHandler;
use Vaulter\Slides\Http\SlidesRouteLabelSource;
use Vaulter\Slides\Schema\SlidesSchema;
use Vaulter\Slides\Schema\SlidesSchemaSets;
use Vaulter\Slides\Types\PresentationDocumentType;

#[Api(since: '1.0')]
final class SlidesModule implements ExtensionPlugin, WithModuleRuntime, WithSchema, WithSlots
{
    use ContributesToSlots;

    public function manifest(): PluginManifest
    {
        return new PluginManifest(
            id: 'vaulter.'.$this->id()->value,
            version: '1.0.0',
            requires: array_map(
                static fn (string $id): string => 'vaulter.'.$id,
                array_keys($this->requires()),
            ),
        );
    }

    public function register(PluginRegistrar $registrar): void {}

    public function moduleRuntime(): PluginModuleSpec
    {
        return new PluginModuleSpec(
            plugin: self::class,
            protocolVersion: $this->version(),
            requires: $this->requires(),
            routes: [dirname(__DIR__).'/routes/slides.php'],
            commands: [RecoverSlidesJobs::class],
            bindings: [SlidesBindings::class],
        );
    }

    public function id(): ModuleId
    {
        return new ModuleId('slides');
    }

    public function version(): string
    {
        return '1.0';
    }

    public function activation(): Activation
    {
        return Activation::Auto;
    }

    /** @return array<string, string> */
    public function requires(): array
    {
        return [
            'core' => '^1.0',
            'drive' => '^1.0',
            'documents' => '^1.0',
            'media' => '^1.0',
        ];
    }

    public function migrationPath(): string
    {
        return dirname(__DIR__).'/database/migrations';
    }

    public function tablePrefix(): string
    {
        return 'v_';
    }

    /** @return list<string> */
    public function tableNouns(): array
    {
        return app(SlidesSchema::class)->entities();
    }

    /** @return list<class-string> */
    public function schemaSetProviders(): array
    {
        return [SlidesSchemaSets::class];
    }

    /** @return list<class-string> */
    public function schemaComponents(): array
    {
        return [SlidesSchema::class];
    }

    /** @return list<array{slot: class-string, id: string, implementation: class-string, key?: string}> */
    public function slotContributions(): array
    {
        return [
            [
                'slot' => DocumentType::class,
                'id' => 'slides.type.presentation',
                'implementation' => PresentationDocumentType::class,
                'key' => PresentationDocumentType::KEY,
            ],
            [
                'slot' => FileHandler::class,
                'id' => 'slides.file-handler.presentations',
                'implementation' => SlidesFileHandler::class,
                'key' => SlidesFileHandler::KEY,
            ],
            [
                'slot' => RouteLabelSource::class,
                'id' => 'slides.routes',
                'implementation' => SlidesRouteLabelSource::class,
            ],
        ];
    }
}
