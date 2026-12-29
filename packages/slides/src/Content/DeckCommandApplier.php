<?php

declare(strict_types=1);

namespace Vaulter\Slides\Content;

use Illuminate\Support\Str;
use Packman\Attributes\Api;
use Vaulter\Documents\Exceptions\InvalidDocumentContentException;
use Vaulter\Slides\Configuration\SlidesLimits;
use Vaulter\Slides\Data\SlidesErrorCode;
use Vaulter\Slides\Data\SlidesProblem;

/**
 * Pure command applier supporting all 12 presentation operations with recursive GroupShape
 * handling, unsupported-part preservation, budget enforcement, and exact undo inverses.
 */
#[Api(since: '1.0')]
final readonly class DeckCommandApplier
{
    public const array SUPPORTED_OPERATIONS = [
        'move_shape',
        'update_shape_text',
        'set_slide_notes',
        'set_slide_hidden',
        'reorder_slide',
        'add_shape',
        'delete_shape',
        'add_slide',
        'duplicate_slide',
        'delete_slide',
        'set_slide_background',
        'set_slide_layout',
    ];

    public function __construct(private DeckCodec $codec) {}

    /**
     * @param  array<string, mixed>                                    $deck
     * @param  array<string, mixed>                                    $operation
     * @return array{deck: DeckContent, inverse: array<string, mixed>}
     */
    public function apply(array $deck, array $operation, int $nextPosition): array
    {
        $type = $operation['type'] ?? null;
        if (!is_string($type) || !in_array($type, self::SUPPORTED_OPERATIONS, true)) {
            throw new SlidesProblem(SlidesErrorCode::InvalidCommand, 'Unsupported presentation operation type.');
        }

        $limits = SlidesLimits::fromConfig();
        /** @var array<int, mixed> $slides */
        $slides = is_array($deck['slides'] ?? null) ? array_values($deck['slides']) : [];

        $inverse = match ($type) {
            'move_shape' => $this->moveShape($slides, $operation),
            'update_shape_text' => $this->updateShapeText($slides, $operation),
            'set_slide_notes' => $this->setSlideNotes($slides, $operation),
            'set_slide_hidden' => $this->setSlideHidden($slides, $operation),
            'reorder_slide' => $this->reorderSlide($slides, $operation),
            'add_shape' => $this->addShape($slides, $operation, $limits),
            'delete_shape' => $this->deleteShape($slides, $operation),
            'add_slide' => $this->addSlide($slides, $operation, $limits),
            'duplicate_slide' => $this->duplicateSlide($slides, $operation, $limits),
            'delete_slide' => $this->deleteSlide($slides, $operation),
            'set_slide_background' => $this->setSlideBackground($slides, $operation),
            'set_slide_layout' => $this->setSlideLayout($slides, $operation),
        };

        $deck['slides'] = array_values($slides);
        $deck['revision'] = 'rev-'.($nextPosition + 1);

        try {
            $content = $this->codec->decode($deck, 1);
        } catch (InvalidDocumentContentException $exception) {
            throw new SlidesProblem(SlidesErrorCode::InvalidCommand, $exception->getMessage());
        }

        if (!$content instanceof DeckContent) {
            throw new SlidesProblem(SlidesErrorCode::UnsupportedContent, 'Decoded content is not a valid DeckContent.');
        }

        return [
            'deck' => $content,
            'inverse' => $inverse,
        ];
    }

    /**
     * @param  array<int, mixed>    $slides
     * @param  array<string, mixed> $op
     * @return array<string, mixed>
     */
    private function moveShape(array &$slides, array $op): array
    {
        $slideId = $this->requireString($op['slideId'] ?? null, 'slideId');
        $shapeId = $this->requireString($op['shapeId'] ?? null, 'shapeId');
        $x = $op['x'] ?? null;
        $y = $op['y'] ?? null;
        if ((!is_int($x) && !is_float($x)) || !is_finite((float) $x)
            || (!is_int($y) && !is_float($y)) || !is_finite((float) $y)) {
            throw new SlidesProblem(SlidesErrorCode::InvalidCommand, 'move_shape coordinates must be finite numbers.');
        }

        $slideIndex = $this->requireSlideIndex($slides, $slideId);
        /** @var array<string, mixed> $slide */
        $slide = $slides[$slideIndex];
        /** @var list<array<string, mixed>> $shapes */
        $shapes = is_array($slide['shapes'] ?? null) ? array_values($slide['shapes']) : [];

        $previous = null;
        $updated = $this->mapShapeRecursive($shapes, $shapeId, static function (array $shape) use ($x, $y, &$previous): array {
            if (($shape['kind'] ?? null) === 'unsupported') {
                throw new SlidesProblem(SlidesErrorCode::UnsupportedTarget, 'Unsupported shapes cannot be modified; source preserved.');
            }
            $geometry = is_array($shape['geometry'] ?? null) ? $shape['geometry'] : [];
            $previous = [
                'x' => $geometry['x'] ?? 0,
                'y' => $geometry['y'] ?? 0,
            ];
            $geometry['x'] = $x;
            $geometry['y'] = $y;
            $shape['geometry'] = $geometry;

            return $shape;
        });

        if ($previous === null) {
            throw new SlidesProblem(SlidesErrorCode::ResourceUnavailable, sprintf('Shape "%s" not found on slide "%s".', $shapeId, $slideId));
        }

        $slide['shapes'] = $updated;
        $slides[$slideIndex] = $slide;

        return [
            'type' => 'move_shape',
            'slideId' => $slideId,
            'shapeId' => $shapeId,
            'x' => $previous['x'],
            'y' => $previous['y'],
        ];
    }

    /**
     * @param  array<int, mixed>    $slides
     * @param  array<string, mixed> $op
     * @return array<string, mixed>
     */
    private function updateShapeText(array &$slides, array $op): array
    {
        $slideId = $this->requireString($op['slideId'] ?? null, 'slideId');
        $shapeId = $this->requireString($op['shapeId'] ?? null, 'shapeId');
        try {
            $this->codec->validateTextRuns($op['runs'] ?? null);
        } catch (InvalidDocumentContentException $exception) {
            throw new SlidesProblem(SlidesErrorCode::InvalidCommand, $exception->getMessage());
        }
        /** @var list<array<string, mixed>> $runs */
        $runs = $op['runs'];

        $slideIndex = $this->requireSlideIndex($slides, $slideId);
        /** @var array<string, mixed> $slide */
        $slide = $slides[$slideIndex];
        /** @var list<array<string, mixed>> $shapes */
        $shapes = is_array($slide['shapes'] ?? null) ? array_values($slide['shapes']) : [];

        $previousRuns = null;
        $updated = $this->mapShapeRecursive($shapes, $shapeId, static function (array $shape) use ($runs, &$previousRuns): array {
            if (($shape['kind'] ?? null) !== 'text') {
                throw new SlidesProblem(SlidesErrorCode::UnsupportedTarget, 'Target shape is not a text shape.');
            }
            $previousRuns = is_array($shape['runs'] ?? null) ? $shape['runs'] : [];
            $shape['runs'] = $runs;

            return $shape;
        });

        if ($previousRuns === null) {
            throw new SlidesProblem(SlidesErrorCode::ResourceUnavailable, sprintf('Shape "%s" not found on slide "%s".', $shapeId, $slideId));
        }

        $slide['shapes'] = $updated;
        $slides[$slideIndex] = $slide;

        return [
            'type' => 'update_shape_text',
            'slideId' => $slideId,
            'shapeId' => $shapeId,
            'runs' => $previousRuns,
        ];
    }

    /**
     * @param  array<int, mixed>    $slides
     * @param  array<string, mixed> $op
     * @return array<string, mixed>
     */
    private function setSlideNotes(array &$slides, array $op): array
    {
        $slideId = $this->requireString($op['slideId'] ?? null, 'slideId');
        if (!is_string($op['notes'] ?? null)) {
            throw new SlidesProblem(SlidesErrorCode::InvalidCommand, 'notes must be a string.');
        }

        $slideIndex = $this->requireSlideIndex($slides, $slideId);
        /** @var array<string, mixed> $slide */
        $slide = $slides[$slideIndex];
        $previousNotes = is_string($slide['notes'] ?? null) ? $slide['notes'] : '';
        $slide['notes'] = $op['notes'];
        $slides[$slideIndex] = $slide;

        return [
            'type' => 'set_slide_notes',
            'slideId' => $slideId,
            'notes' => $previousNotes,
        ];
    }

    /**
     * @param  array<int, mixed>    $slides
     * @param  array<string, mixed> $op
     * @return array<string, mixed>
     */
    private function setSlideHidden(array &$slides, array $op): array
    {
        $slideId = $this->requireString($op['slideId'] ?? null, 'slideId');
        if (!is_bool($op['hidden'] ?? null)) {
            throw new SlidesProblem(SlidesErrorCode::InvalidCommand, 'hidden must be a boolean.');
        }

        $slideIndex = $this->requireSlideIndex($slides, $slideId);
        /** @var array<string, mixed> $slide */
        $slide = $slides[$slideIndex];
        $previousHidden = ($slide['hidden'] ?? false) === true;
        $slide['hidden'] = $op['hidden'];
        $slides[$slideIndex] = $slide;

        return [
            'type' => 'set_slide_hidden',
            'slideId' => $slideId,
            'hidden' => $previousHidden,
        ];
    }

    /**
     * @param  array<int, mixed>    $slides
     * @param  array<string, mixed> $op
     * @return array<string, mixed>
     */
    private function reorderSlide(array &$slides, array $op): array
    {
        $slideId = $this->requireString($op['slideId'] ?? null, 'slideId');
        $targetIndex = $op['targetIndex'] ?? null;
        if (!is_int($targetIndex) || $targetIndex < 0 || $targetIndex >= count($slides)) {
            throw new SlidesProblem(SlidesErrorCode::InvalidCommand, 'Invalid reorder targetIndex.');
        }

        $slideIndex = $this->requireSlideIndex($slides, $slideId);
        $moved = $slides[$slideIndex];
        array_splice($slides, $slideIndex, 1);
        array_splice($slides, $targetIndex, 0, [$moved]);

        return [
            'type' => 'reorder_slide',
            'slideId' => $slideId,
            'targetIndex' => $slideIndex,
        ];
    }

    /**
     * @param  array<int, mixed>    $slides
     * @param  array<string, mixed> $op
     * @return array<string, mixed>
     */
    private function addShape(array &$slides, array $op, SlidesLimits $limits): array
    {
        $slideId = $this->requireString($op['slideId'] ?? null, 'slideId');
        $shape = $op['shape'] ?? null;
        if (!is_array($shape)) {
            throw new SlidesProblem(SlidesErrorCode::InvalidCommand, 'add_shape requires a valid shape object.');
        }
        $parentGroupId = null;
        if (array_key_exists('parentGroupId', $op) && $op['parentGroupId'] !== null) {
            $parentGroupId = $this->requireString($op['parentGroupId'], 'parentGroupId');
        }
        $insertIndex = null;
        if (array_key_exists('insertIndex', $op) && $op['insertIndex'] !== null) {
            if (!is_int($op['insertIndex']) || $op['insertIndex'] < 0) {
                throw new SlidesProblem(SlidesErrorCode::InvalidCommand, 'insertIndex must be a non-negative integer.');
            }
            $insertIndex = $op['insertIndex'];
        }

        $slideIndex = $this->requireSlideIndex($slides, $slideId);
        /** @var array<string, mixed> $slide */
        $slide = $slides[$slideIndex];
        /** @var list<array<string, mixed>> $shapes */
        $shapes = is_array($slide['shapes'] ?? null) ? array_values($slide['shapes']) : [];

        $existingIds = [];
        $existingCount = 0;
        $this->collectShapeIds($shapes, $existingIds, $existingCount);

        $newIds = [];
        $newCount = 0;
        try {
            $this->codec->validateShape($shape, $newIds, $newCount, $parentGroupId === null ? 0 : 1, $limits);
        } catch (InvalidDocumentContentException $exception) {
            throw new SlidesProblem(SlidesErrorCode::InvalidCommand, $exception->getMessage());
        }

        foreach (array_keys($newIds) as $candidateId) {
            if (isset($existingIds[$candidateId])) {
                throw new SlidesProblem(SlidesErrorCode::DuplicateShapeId, sprintf('Shape "%s" already exists on slide "%s".', $candidateId, $slideId));
            }
        }
        if ($existingCount + $newCount > $limits->maxShapesPerSlide) {
            throw new SlidesProblem(SlidesErrorCode::InvalidCommand, 'Adding shape exceeds max shapes per slide budget.');
        }

        /** @var array<string, mixed> $typedShape */
        $typedShape = $shape;
        $shapeId = is_string($typedShape['shapeId'] ?? null) ? $typedShape['shapeId'] : '';

        if ($parentGroupId === null) {
            $idx = $insertIndex === null ? count($shapes) : min($insertIndex, count($shapes));
            array_splice($shapes, $idx, 0, [$typedShape]);
            $slide['shapes'] = $shapes;
        } else {
            $inserted = false;
            $slide['shapes'] = $this->mapShapeRecursive($shapes, $parentGroupId, static function (array $group) use ($typedShape, $insertIndex, &$inserted): array {
                if (($group['kind'] ?? null) !== 'group') {
                    throw new SlidesProblem(SlidesErrorCode::UnsupportedTarget, 'parentGroupId does not reference a group shape.');
                }
                /** @var list<array<string, mixed>> $children */
                $children = is_array($group['children'] ?? null) ? array_values($group['children']) : [];
                $idx = $insertIndex === null ? count($children) : min($insertIndex, count($children));
                array_splice($children, $idx, 0, [$typedShape]);
                $group['children'] = $children;
                $inserted = true;

                return $group;
            });
            if (!$inserted) {
                throw new SlidesProblem(SlidesErrorCode::ResourceUnavailable, sprintf('Parent group "%s" not found on slide "%s".', $parentGroupId, $slideId));
            }
        }

        $slides[$slideIndex] = $slide;

        return [
            'type' => 'delete_shape',
            'slideId' => $slideId,
            'shapeId' => $shapeId,
        ];
    }

    /**
     * @param  array<int, mixed>    $slides
     * @param  array<string, mixed> $op
     * @return array<string, mixed>
     */
    private function deleteShape(array &$slides, array $op): array
    {
        $slideId = $this->requireString($op['slideId'] ?? null, 'slideId');
        $shapeId = $this->requireString($op['shapeId'] ?? null, 'shapeId');

        $slideIndex = $this->requireSlideIndex($slides, $slideId);
        /** @var array<string, mixed> $slide */
        $slide = $slides[$slideIndex];
        /** @var list<array<string, mixed>> $shapes */
        $shapes = is_array($slide['shapes'] ?? null) ? array_values($slide['shapes']) : [];

        $removed = null;
        $removedIndex = 0;
        $parentGroupId = null;

        $updated = $this->deleteShapeRecursive($shapes, $shapeId, null, $removed, $removedIndex, $parentGroupId);
        if ($removed === null) {
            throw new SlidesProblem(SlidesErrorCode::ResourceUnavailable, sprintf('Shape "%s" not found on slide "%s".', $shapeId, $slideId));
        }

        $slide['shapes'] = $updated;
        $slides[$slideIndex] = $slide;

        $inverse = [
            'type' => 'add_shape',
            'slideId' => $slideId,
            'shape' => $removed,
            'insertIndex' => $removedIndex,
        ];
        if ($parentGroupId !== null) {
            $inverse['parentGroupId'] = $parentGroupId;
        }

        return $inverse;
    }

    /**
     * @param  array<int, mixed>    $slides
     * @param  array<string, mixed> $op
     * @return array<string, mixed>
     */
    private function addSlide(array &$slides, array $op, SlidesLimits $limits): array
    {
        $slide = $op['slide'] ?? null;
        if (!is_array($slide)) {
            throw new SlidesProblem(SlidesErrorCode::InvalidCommand, 'add_slide requires a valid slide object.');
        }
        if (count($slides) >= $limits->maxSlides) {
            throw new SlidesProblem(SlidesErrorCode::InvalidCommand, 'Presentation exceeds max slide limit.');
        }

        $existingSlides = [];
        foreach ($slides as $existing) {
            if (is_array($existing) && is_string($existing['slideId'] ?? null)) {
                $existingSlides[$existing['slideId']] = true;
            }
        }
        $candidateId = $slide['slideId'] ?? null;
        if (is_string($candidateId) && isset($existingSlides[$candidateId])) {
            throw new SlidesProblem(SlidesErrorCode::DuplicateSlideId, sprintf('Slide "%s" already exists.', $candidateId));
        }

        try {
            $this->codec->validateSlide($slide, $existingSlides, $limits);
        } catch (InvalidDocumentContentException $exception) {
            throw new SlidesProblem(SlidesErrorCode::InvalidCommand, $exception->getMessage());
        }

        $insertIndex = count($slides);
        if (array_key_exists('insertIndex', $op) && $op['insertIndex'] !== null) {
            if (!is_int($op['insertIndex']) || $op['insertIndex'] < 0 || $op['insertIndex'] > count($slides)) {
                throw new SlidesProblem(SlidesErrorCode::InvalidCommand, 'Invalid insertIndex for add_slide.');
            }
            $insertIndex = $op['insertIndex'];
        }

        array_splice($slides, $insertIndex, 0, [$slide]);

        return [
            'type' => 'delete_slide',
            'slideId' => $this->requireString($slide['slideId'] ?? null, 'slideId'),
        ];
    }

    /**
     * @param  array<int, mixed>    $slides
     * @param  array<string, mixed> $op
     * @return array<string, mixed>
     */
    private function duplicateSlide(array &$slides, array $op, SlidesLimits $limits): array
    {
        $sourceSlideId = $this->requireString($op['slideId'] ?? null, 'slideId');
        $newSlideId = array_key_exists('newSlideId', $op) && $op['newSlideId'] !== null
            ? $this->requireString($op['newSlideId'], 'newSlideId')
            : 'slide-'.Str::uuid7()->toString();

        if (count($slides) >= $limits->maxSlides) {
            throw new SlidesProblem(SlidesErrorCode::InvalidCommand, 'Presentation exceeds max slide limit.');
        }
        foreach ($slides as $existing) {
            if (is_array($existing) && ($existing['slideId'] ?? null) === $newSlideId) {
                throw new SlidesProblem(SlidesErrorCode::DuplicateSlideId, sprintf('Slide "%s" already exists.', $newSlideId));
            }
        }

        $sourceIndex = $this->requireSlideIndex($slides, $sourceSlideId);
        /** @var array<string, mixed> $copy */
        $copy = json_decode(json_encode($slides[$sourceIndex], JSON_THROW_ON_ERROR), true, 128, JSON_THROW_ON_ERROR);
        $copy['slideId'] = $newSlideId;

        $insertIndex = $sourceIndex + 1;
        if (array_key_exists('insertIndex', $op) && $op['insertIndex'] !== null) {
            if (!is_int($op['insertIndex']) || $op['insertIndex'] < 0 || $op['insertIndex'] > count($slides)) {
                throw new SlidesProblem(SlidesErrorCode::InvalidCommand, 'Invalid insertIndex for duplicate_slide.');
            }
            $insertIndex = $op['insertIndex'];
        }

        array_splice($slides, $insertIndex, 0, [$copy]);

        return [
            'type' => 'delete_slide',
            'slideId' => $newSlideId,
        ];
    }

    /**
     * @param  array<int, mixed>    $slides
     * @param  array<string, mixed> $op
     * @return array<string, mixed>
     */
    private function deleteSlide(array &$slides, array $op): array
    {
        $slideId = $this->requireString($op['slideId'] ?? null, 'slideId');
        $slideIndex = $this->requireSlideIndex($slides, $slideId);
        /** @var array<string, mixed> $slide */
        $slide = $slides[$slideIndex];

        if (is_array($slide['unsupportedParts'] ?? null) && $slide['unsupportedParts'] !== []) {
            throw new SlidesProblem(SlidesErrorCode::UnsupportedTarget, 'Slide contains preserved unsupported parts and cannot be deleted destructively.');
        }
        /** @var list<array<string, mixed>> $shapes */
        $shapes = is_array($slide['shapes'] ?? null) ? array_values($slide['shapes']) : [];
        if ($this->containsUnsupportedShape($shapes)) {
            throw new SlidesProblem(SlidesErrorCode::UnsupportedTarget, 'Slide contains preserved unsupported shapes and cannot be deleted destructively.');
        }

        array_splice($slides, $slideIndex, 1);

        return [
            'type' => 'add_slide',
            'slide' => $slide,
            'insertIndex' => $slideIndex,
        ];
    }

    /**
     * @param  array<int, mixed>    $slides
     * @param  array<string, mixed> $op
     * @return array<string, mixed>
     */
    private function setSlideBackground(array &$slides, array $op): array
    {
        $slideId = $this->requireString($op['slideId'] ?? null, 'slideId');
        $background = $op['background'] ?? null;
        if (!is_array($background)) {
            throw new SlidesProblem(SlidesErrorCode::InvalidCommand, 'set_slide_background requires a background object.');
        }
        try {
            $this->codec->validateBackground($background);
        } catch (InvalidDocumentContentException $exception) {
            throw new SlidesProblem(SlidesErrorCode::InvalidCommand, $exception->getMessage());
        }

        $slideIndex = $this->requireSlideIndex($slides, $slideId);
        /** @var array<string, mixed> $slide */
        $slide = $slides[$slideIndex];
        $previous = is_array($slide['background'] ?? null) ? $slide['background'] : ['kind' => 'none'];
        $slide['background'] = $background;
        $slides[$slideIndex] = $slide;

        return [
            'type' => 'set_slide_background',
            'slideId' => $slideId,
            'background' => $previous,
        ];
    }

    /**
     * @param  array<int, mixed>    $slides
     * @param  array<string, mixed> $op
     * @return array<string, mixed>
     */
    private function setSlideLayout(array &$slides, array $op): array
    {
        $slideId = $this->requireString($op['slideId'] ?? null, 'slideId');
        $layout = $this->requireString($op['layout'] ?? null, 'layout');

        $slideIndex = $this->requireSlideIndex($slides, $slideId);
        /** @var array<string, mixed> $slide */
        $slide = $slides[$slideIndex];
        $previous = is_string($slide['layout'] ?? null) && $slide['layout'] !== '' ? $slide['layout'] : 'blank';
        $slide['layout'] = $layout;
        $slides[$slideIndex] = $slide;

        return [
            'type' => 'set_slide_layout',
            'slideId' => $slideId,
            'layout' => $previous,
        ];
    }

    /**
     * @param  list<array<string, mixed>>                           $shapes
     * @param  callable(array<string, mixed>): array<string, mixed> $transform
     * @return list<array<string, mixed>>
     */
    private function mapShapeRecursive(array $shapes, string $targetShapeId, callable $transform): array
    {
        $out = [];
        foreach ($shapes as $shape) {
            if (($shape['shapeId'] ?? null) === $targetShapeId) {
                $out[] = $transform($shape);

                continue;
            }
            if (($shape['kind'] ?? null) === 'group' && is_array($shape['children'] ?? null)) {
                /** @var list<array<string, mixed>> $children */
                $children = array_values($shape['children']);
                $shape['children'] = $this->mapShapeRecursive($children, $targetShapeId, $transform);
            }
            $out[] = $shape;
        }

        return $out;
    }

    /**
     * @param  list<array<string, mixed>> $shapes
     * @param  array<string, mixed>|null  $removed
     * @return list<array<string, mixed>>
     */
    private function deleteShapeRecursive(
        array $shapes,
        string $targetShapeId,
        ?string $currentGroupId,
        ?array &$removed,
        int &$removedIndex,
        ?string &$parentGroupId,
    ): array {
        $out = [];
        foreach ($shapes as $index => $shape) {
            if (($shape['shapeId'] ?? null) === $targetShapeId) {
                if (($shape['kind'] ?? null) === 'unsupported'
                    || (($shape['kind'] ?? null) === 'group' && $this->containsUnsupportedShape([$shape]))) {
                    throw new SlidesProblem(
                        SlidesErrorCode::UnsupportedTarget,
                        'Unsupported shape or group containing an unsupported shape cannot be deleted destructively; source preserved.',
                    );
                }
                $removed = $shape;
                $removedIndex = $index;
                $parentGroupId = $currentGroupId;

                continue;
            }
            if ($removed === null && ($shape['kind'] ?? null) === 'group' && is_array($shape['children'] ?? null)) {
                /** @var list<array<string, mixed>> $children */
                $children = array_values($shape['children']);
                $groupId = is_string($shape['shapeId'] ?? null) ? $shape['shapeId'] : null;
                $shape['children'] = $this->deleteShapeRecursive($children, $targetShapeId, $groupId, $removed, $removedIndex, $parentGroupId);
            }
            $out[] = $shape;
        }

        return $out;
    }

    /**
     * @param list<array<string, mixed>> $shapes
     */
    private function containsUnsupportedShape(array $shapes): bool
    {
        foreach ($shapes as $shape) {
            if (($shape['kind'] ?? null) === 'unsupported') {
                return true;
            }
            if (($shape['kind'] ?? null) === 'group' && is_array($shape['children'] ?? null)) {
                /** @var list<array<string, mixed>> $children */
                $children = array_values($shape['children']);
                if ($this->containsUnsupportedShape($children)) {
                    return true;
                }
            }
        }

        return false;
    }

    /**
     * @param list<array<string, mixed>> $shapes
     * @param array<string, bool>        $ids
     */
    private function collectShapeIds(array $shapes, array &$ids, int &$count): void
    {
        foreach ($shapes as $shape) {
            $count++;
            if (is_string($shape['shapeId'] ?? null) && $shape['shapeId'] !== '') {
                $ids[$shape['shapeId']] = true;
            }
            if (($shape['kind'] ?? null) === 'group' && is_array($shape['children'] ?? null)) {
                /** @var list<array<string, mixed>> $children */
                $children = array_values($shape['children']);
                $this->collectShapeIds($children, $ids, $count);
            }
        }
    }

    /**
     * @param array<int, mixed> $slides
     */
    private function requireSlideIndex(array $slides, string $slideId): int
    {
        foreach ($slides as $index => $slide) {
            if (is_array($slide) && ($slide['slideId'] ?? null) === $slideId) {
                return $index;
            }
        }

        throw new SlidesProblem(SlidesErrorCode::ResourceUnavailable, sprintf('Slide "%s" not found.', $slideId));
    }

    private function requireString(mixed $value, string $field): string
    {
        if (!is_string($value) || trim($value) === '') {
            throw new SlidesProblem(SlidesErrorCode::InvalidCommand, sprintf('%s must be a non-empty string.', $field));
        }

        return $value;
    }
}
