<?php

declare(strict_types=1);

namespace Vaulter\Slides\Content;

use Illuminate\Support\Str;
use Packman\Attributes\Api;
use Vaulter\Documents\Contracts\DocumentCodec;
use Vaulter\Documents\Contracts\DocumentContent;
use Vaulter\Documents\Exceptions\InvalidDocumentContentException;
use Vaulter\Slides\Configuration\SlidesLimits;

#[Api(since: '1.0')]
final readonly class DeckCodec implements DocumentCodec
{
    private const array ALLOWED_BACKGROUND_KINDS = ['solid', 'image', 'gradient', 'none'];

    private const array ALLOWED_SHAPE_KINDS = ['text', 'image', 'table', 'chart', 'group', 'unsupported'];

    private const array ALLOWED_CHART_TYPES = ['bar', 'line', 'pie', 'area', 'scatter'];

    private const array ALLOWED_TRIGGERS = ['onClick', 'withPrevious', 'afterPrevious'];

    private const string UNSAFE_URL_PATTERN = '/^\s*(?:javascript|vbscript|file):|^\s*data:(?:text\/html|image\/svg\+xml)/i';

    public static function blank(string $title = 'Untitled Presentation'): DeckContent
    {
        $deckId = 'deck-'.Str::uuid7()->toString();
        $slideId = 'slide-'.Str::uuid7()->toString();
        $titleShapeId = 'shape-'.Str::uuid7()->toString();

        return new DeckContent([
            'deckId' => $deckId,
            'revision' => 'rev-1',
            'title' => $title !== '' ? $title : 'Untitled Presentation',
            'sourceFormat' => 'pptx',
            'slideWidth' => 1280,
            'slideHeight' => 720,
            'slides' => [
                [
                    'slideId' => $slideId,
                    'hidden' => false,
                    'notes' => '',
                    'layout' => 'title',
                    'background' => [
                        'kind' => 'solid',
                        'value' => '#ffffff',
                    ],
                    'shapes' => [
                        [
                            'kind' => 'text',
                            'shapeId' => $titleShapeId,
                            'layerOrder' => 10,
                            'geometry' => [
                                'x' => 96,
                                'y' => 240,
                                'width' => 1088,
                                'height' => 120,
                            ],
                            'runs' => [
                                [
                                    'text' => $title !== '' ? $title : 'Untitled Presentation',
                                    'font' => [
                                        'family' => 'Inter',
                                        'sizePt' => 44,
                                        'bold' => true,
                                        'color' => '#0f172a',
                                    ],
                                ],
                            ],
                        ],
                    ],
                ],
            ],
        ]);
    }

    public function maxSizeBytes(): int
    {
        return SlidesLimits::fromConfig()->maxSnapshotBytes;
    }

    /**
     * @param array<string, mixed> $raw
     */
    public function decode(array $raw, int $schemaVersion): DocumentContent
    {
        if ($schemaVersion !== 1) {
            throw InvalidDocumentContentException::malformedNode('presentation', 'schemaVersion');
        }

        $limits = SlidesLimits::fromConfig();
        $encoded = json_encode($raw, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_THROW_ON_ERROR);
        if (strlen($encoded) > $limits->maxSnapshotBytes) {
            throw InvalidDocumentContentException::tooLargeBytes(strlen($encoded), $limits->maxSnapshotBytes);
        }

        $this->assertNonEmptyString($raw['deckId'] ?? null, 'deckId');
        $this->assertNonEmptyString($raw['revision'] ?? null, 'revision');
        if (!is_string($raw['title'] ?? null)) {
            throw InvalidDocumentContentException::malformedNode('presentation', 'title');
        }
        $sourceFormat = $raw['sourceFormat'] ?? null;
        if ($sourceFormat !== 'pptx' && $sourceFormat !== 'ppt') {
            throw InvalidDocumentContentException::malformedNode('presentation', 'sourceFormat');
        }
        if (array_key_exists('convertedFromFormat', $raw) && $raw['convertedFromFormat'] !== null
            && $raw['convertedFromFormat'] !== 'pptx' && $raw['convertedFromFormat'] !== 'ppt') {
            throw InvalidDocumentContentException::malformedNode('presentation', 'convertedFromFormat');
        }

        $this->assertPositiveFinite($raw['slideWidth'] ?? null, 'slideWidth');
        $this->assertPositiveFinite($raw['slideHeight'] ?? null, 'slideHeight');

        $slides = $raw['slides'] ?? null;
        if (!is_array($slides) || !array_is_list($slides)) {
            throw InvalidDocumentContentException::malformedNode('presentation', 'slides');
        }
        if (count($slides) > $limits->maxSlides) {
            throw InvalidDocumentContentException::malformedNode('presentation', 'slides.limit');
        }

        $seenSlides = [];
        foreach ($slides as $slideIndex => $slide) {
            if (!is_array($slide)) {
                throw InvalidDocumentContentException::malformedNode('slide', (string) $slideIndex);
            }
            $this->validateSlide($slide, $seenSlides, $limits);
        }

        if (array_key_exists('unsupportedParts', $raw) && $raw['unsupportedParts'] !== null) {
            $this->validateUnsupportedParts($raw['unsupportedParts'], 'deck.unsupportedParts');
        }

        return new DeckContent($raw);
    }

    /**
     * Validates a single slide object (shared by DeckCodec and DeckCommandApplier).
     *
     * @param array<array-key, mixed> $slide
     * @param array<string, bool>     $seenSlides
     */
    public function validateSlide(array $slide, array &$seenSlides, SlidesLimits $limits): void
    {
        $slideId = $slide['slideId'] ?? null;
        $this->assertNonEmptyString($slideId, 'slide.slideId');
        /** @var string $slideId */
        if (isset($seenSlides[$slideId])) {
            throw InvalidDocumentContentException::malformedNode('slide', 'duplicate_slideId');
        }
        $seenSlides[$slideId] = true;

        if (!is_bool($slide['hidden'] ?? null)) {
            throw InvalidDocumentContentException::malformedNode('slide', 'hidden');
        }
        if (!is_string($slide['notes'] ?? null)) {
            throw InvalidDocumentContentException::malformedNode('slide', 'notes');
        }
        if (array_key_exists('layout', $slide) && $slide['layout'] !== null && (!is_string($slide['layout']) || trim($slide['layout']) === '')) {
            throw InvalidDocumentContentException::malformedNode('slide', 'layout');
        }

        $background = $slide['background'] ?? null;
        if (!is_array($background)) {
            throw InvalidDocumentContentException::malformedNode('slide', 'background');
        }
        $this->validateBackground($background);

        $shapes = $slide['shapes'] ?? null;
        if (!is_array($shapes) || !array_is_list($shapes)) {
            throw InvalidDocumentContentException::malformedNode('slide', 'shapes');
        }
        if (count($shapes) > $limits->maxShapesPerSlide) {
            throw InvalidDocumentContentException::malformedNode('slide', 'shapes.limit');
        }

        $seenShapes = [];
        $shapeCount = 0;
        foreach ($shapes as $shape) {
            if (!is_array($shape)) {
                throw InvalidDocumentContentException::malformedNode('shape', 'object');
            }
            $this->validateShape($shape, $seenShapes, $shapeCount, 0, $limits);
        }

        if (array_key_exists('animations', $slide) && $slide['animations'] !== null) {
            $animations = $slide['animations'];
            if (!is_array($animations) || !array_is_list($animations)) {
                throw InvalidDocumentContentException::malformedNode('slide', 'animations');
            }
            foreach ($animations as $animation) {
                if (!is_array($animation)) {
                    throw InvalidDocumentContentException::malformedNode('animation', 'object');
                }
                $this->assertNonEmptyString($animation['animationId'] ?? null, 'animation.animationId');
                $targetShapeId = $animation['targetShapeId'] ?? null;
                $this->assertNonEmptyString($targetShapeId, 'animation.targetShapeId');
                /** @var string $targetShapeId */
                if (!isset($seenShapes[$targetShapeId])) {
                    throw InvalidDocumentContentException::malformedNode('animation', 'targetShapeId');
                }
                if (!is_string($animation['trigger'] ?? null) || !in_array($animation['trigger'], self::ALLOWED_TRIGGERS, true)) {
                    throw InvalidDocumentContentException::malformedNode('animation', 'trigger');
                }
                $this->assertNonEmptyString($animation['effectType'] ?? null, 'animation.effectType');
                if (!is_bool($animation['supported'] ?? null)) {
                    throw InvalidDocumentContentException::malformedNode('animation', 'supported');
                }
                if (array_key_exists('durationMs', $animation) && $animation['durationMs'] !== null) {
                    $this->assertNonNegativeFinite($animation['durationMs'], 'animation.durationMs');
                }
            }
        }

        if (array_key_exists('unsupportedParts', $slide) && $slide['unsupportedParts'] !== null) {
            $this->validateUnsupportedParts($slide['unsupportedParts'], 'slide.unsupportedParts');
        }
    }

    /**
     * @param array<array-key, mixed> $background
     */
    public function validateBackground(array $background): void
    {
        $kind = $background['kind'] ?? null;
        if (!is_string($kind) || !in_array($kind, self::ALLOWED_BACKGROUND_KINDS, true)) {
            throw InvalidDocumentContentException::malformedNode('background', 'kind');
        }
        if (array_key_exists('value', $background) && $background['value'] !== null) {
            if (!is_string($background['value'])) {
                throw InvalidDocumentContentException::malformedNode('background', 'value');
            }
            if ($kind === 'image' && preg_match(self::UNSAFE_URL_PATTERN, $background['value']) === 1) {
                throw InvalidDocumentContentException::disallowedUrlScheme($background['value']);
            }
        }
    }

    /**
     * Validates a shape and all nested group children recursively.
     *
     * @param array<array-key, mixed> $shape
     * @param array<string, bool>     $seenShapes
     */
    public function validateShape(
        array $shape,
        array &$seenShapes,
        int &$shapeCount,
        int $depth,
        SlidesLimits $limits,
    ): void {
        if ($depth > $limits->maxGroupDepth) {
            throw InvalidDocumentContentException::malformedNode('shape', 'group_depth');
        }
        $shapeCount++;
        if ($shapeCount > $limits->maxShapesPerSlide) {
            throw InvalidDocumentContentException::malformedNode('shape', 'shapes.limit');
        }

        $kind = $shape['kind'] ?? null;
        if (!is_string($kind) || !in_array($kind, self::ALLOWED_SHAPE_KINDS, true)) {
            throw InvalidDocumentContentException::malformedNode('shape', 'kind');
        }

        $shapeId = $shape['shapeId'] ?? null;
        $this->assertNonEmptyString($shapeId, 'shape.shapeId');
        /** @var string $shapeId */
        if (isset($seenShapes[$shapeId])) {
            throw InvalidDocumentContentException::malformedNode('shape', 'duplicate_shapeId');
        }
        $seenShapes[$shapeId] = true;

        $this->assertFinite($shape['layerOrder'] ?? null, 'shape.layerOrder');

        $geometry = $shape['geometry'] ?? null;
        if (!is_array($geometry)) {
            throw InvalidDocumentContentException::malformedNode('shape', 'geometry');
        }
        $this->assertFinite($geometry['x'] ?? null, 'geometry.x');
        $this->assertFinite($geometry['y'] ?? null, 'geometry.y');
        $this->assertNonNegativeFinite($geometry['width'] ?? null, 'geometry.width');
        $this->assertNonNegativeFinite($geometry['height'] ?? null, 'geometry.height');
        if (array_key_exists('rotation', $geometry) && $geometry['rotation'] !== null) {
            $this->assertFinite($geometry['rotation'], 'geometry.rotation');
        }

        match ($kind) {
            'text' => $this->validateTextRuns($shape['runs'] ?? null),
            'image' => $this->validateImageShape($shape),
            'table' => $this->validateTableShape($shape, $limits),
            'chart' => $this->validateChartShape($shape),
            'group' => $this->validateGroupShape($shape, $seenShapes, $shapeCount, $depth, $limits),
            'unsupported' => $this->validateUnsupportedPart($shape['part'] ?? null, 'shape.part'),
        };
    }

    public function validateTextRuns(mixed $runs): void
    {
        if (!is_array($runs) || !array_is_list($runs)) {
            throw InvalidDocumentContentException::malformedNode('text', 'runs');
        }
        foreach ($runs as $run) {
            if (!is_array($run) || !is_string($run['text'] ?? null)) {
                throw InvalidDocumentContentException::malformedNode('text', 'run.text');
            }
            $this->validateFont($run['font'] ?? null, 'run.font');
        }
    }

    /**
     * @param array<array-key, mixed> $shape
     */
    private function validateImageShape(array $shape): void
    {
        $assetRef = $shape['assetRef'] ?? null;
        $this->assertNonEmptyString($assetRef, 'image.assetRef');
        /** @var string $assetRef */
        if (preg_match(self::UNSAFE_URL_PATTERN, $assetRef) === 1) {
            throw InvalidDocumentContentException::disallowedUrlScheme($assetRef);
        }
        $this->assertNonEmptyString($shape['mimeType'] ?? null, 'image.mimeType');
    }

    /**
     * @param array<array-key, mixed> $shape
     */
    private function validateTableShape(array $shape, SlidesLimits $limits): void
    {
        $rows = $shape['rows'] ?? null;
        $cols = $shape['cols'] ?? null;
        if (!is_int($rows) || $rows <= 0 || !is_int($cols) || $cols <= 0 || $rows * $cols > $limits->maxTableCells) {
            throw InvalidDocumentContentException::malformedNode('table', 'dimensions');
        }
        $cells = $shape['cells'] ?? null;
        if (!is_array($cells) || !array_is_list($cells)) {
            throw InvalidDocumentContentException::malformedNode('table', 'cells');
        }
        foreach ($cells as $cell) {
            if (!is_array($cell)) {
                throw InvalidDocumentContentException::malformedNode('table', 'cell');
            }
            $r = $cell['row'] ?? null;
            $c = $cell['col'] ?? null;
            $rowSpan = $cell['rowSpan'] ?? 1;
            $colSpan = $cell['colSpan'] ?? 1;
            if (!is_int($r) || !is_int($c) || !is_int($rowSpan) || !is_int($colSpan)
                || $r < 0 || $c < 0 || $rowSpan < 1 || $colSpan < 1
                || $r + $rowSpan > $rows || $c + $colSpan > $cols) {
                throw InvalidDocumentContentException::malformedNode('table', 'cell.bounds');
            }
            if (!is_string($cell['text'] ?? null)) {
                throw InvalidDocumentContentException::malformedNode('table', 'cell.text');
            }
            if (array_key_exists('font', $cell) && $cell['font'] !== null) {
                $this->validateFont($cell['font'], 'table.cell.font');
            }
        }
    }

    /**
     * @param array<array-key, mixed> $shape
     */
    private function validateChartShape(array $shape): void
    {
        $chartType = $shape['chartType'] ?? null;
        if (!is_string($chartType) || !in_array($chartType, self::ALLOWED_CHART_TYPES, true)) {
            throw InvalidDocumentContentException::malformedNode('chart', 'chartType');
        }
        $categories = $shape['categories'] ?? null;
        $series = $shape['series'] ?? null;
        if (!is_array($categories) || !array_is_list($categories) || !is_array($series) || !array_is_list($series)) {
            throw InvalidDocumentContentException::malformedNode('chart', 'categories/series');
        }
        foreach ($categories as $category) {
            if (!is_string($category)) {
                throw InvalidDocumentContentException::malformedNode('chart', 'category');
            }
        }
        $expectedLength = count($categories);
        foreach ($series as $item) {
            if (!is_array($item) || !is_string($item['name'] ?? null)
                || !is_array($item['values'] ?? null) || !array_is_list($item['values'])) {
                throw InvalidDocumentContentException::malformedNode('chart', 'series.item');
            }
            if ($expectedLength > 0 && count($item['values']) !== $expectedLength) {
                throw InvalidDocumentContentException::malformedNode('chart', 'series.alignment');
            }
            foreach ($item['values'] as $value) {
                $this->assertFinite($value, 'chart.series.value');
            }
        }
    }

    /**
     * @param array<array-key, mixed> $shape
     * @param array<string, bool>     $seenShapes
     */
    private function validateGroupShape(
        array $shape,
        array &$seenShapes,
        int &$shapeCount,
        int $depth,
        SlidesLimits $limits,
    ): void {
        $children = $shape['children'] ?? null;
        if (!is_array($children) || !array_is_list($children)) {
            throw InvalidDocumentContentException::malformedNode('group', 'children');
        }
        foreach ($children as $child) {
            if (!is_array($child)) {
                throw InvalidDocumentContentException::malformedNode('group', 'child');
            }
            $this->validateShape($child, $seenShapes, $shapeCount, $depth + 1, $limits);
        }
    }

    private function validateFont(mixed $font, string $field): void
    {
        if (!is_array($font)) {
            throw InvalidDocumentContentException::malformedNode('font', $field);
        }
        $this->assertNonEmptyString($font['family'] ?? null, $field.'.family');
        $this->assertPositiveFinite($font['sizePt'] ?? null, $field.'.sizePt');
        if (array_key_exists('bold', $font) && $font['bold'] !== null && !is_bool($font['bold'])) {
            throw InvalidDocumentContentException::malformedNode('font', $field.'.bold');
        }
        if (array_key_exists('italic', $font) && $font['italic'] !== null && !is_bool($font['italic'])) {
            throw InvalidDocumentContentException::malformedNode('font', $field.'.italic');
        }
        if (array_key_exists('color', $font) && $font['color'] !== null && !is_string($font['color'])) {
            throw InvalidDocumentContentException::malformedNode('font', $field.'.color');
        }
    }

    private function validateUnsupportedParts(mixed $parts, string $field): void
    {
        if (!is_array($parts) || !array_is_list($parts)) {
            throw InvalidDocumentContentException::malformedNode('presentation', $field);
        }
        foreach ($parts as $part) {
            $this->validateUnsupportedPart($part, $field);
        }
    }

    private function validateUnsupportedPart(mixed $part, string $field): void
    {
        if (!is_array($part)) {
            throw InvalidDocumentContentException::malformedNode('unsupportedPart', $field);
        }
        $this->assertNonEmptyString($part['partRef'] ?? null, $field.'.partRef');
        $this->assertNonEmptyString($part['contentType'] ?? null, $field.'.contentType');
        $this->assertNonEmptyString($part['reason'] ?? null, $field.'.reason');
        if (!is_string($part['rawXmlOrPayload'] ?? null)) {
            throw InvalidDocumentContentException::malformedNode('unsupportedPart', $field.'.rawXmlOrPayload');
        }
    }

    private function assertNonEmptyString(mixed $value, string $field): void
    {
        if (!is_string($value) || trim($value) === '') {
            throw InvalidDocumentContentException::malformedNode('presentation', $field);
        }
    }

    private function assertFinite(mixed $value, string $field): void
    {
        if ((!is_int($value) && !is_float($value)) || !is_finite((float) $value)) {
            throw InvalidDocumentContentException::malformedNode('presentation', $field);
        }
    }

    private function assertNonNegativeFinite(mixed $value, string $field): void
    {
        if ((!is_int($value) && !is_float($value)) || !is_finite((float) $value) || (float) $value < 0.0) {
            throw InvalidDocumentContentException::malformedNode('presentation', $field);
        }
    }

    private function assertPositiveFinite(mixed $value, string $field): void
    {
        if ((!is_int($value) && !is_float($value)) || !is_finite((float) $value) || (float) $value <= 0.0) {
            throw InvalidDocumentContentException::malformedNode('presentation', $field);
        }
    }
}
