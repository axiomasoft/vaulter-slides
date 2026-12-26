<?php

declare(strict_types=1);

namespace Vaulter\Slides\Content;

use Packman\Attributes\Api;
use Vaulter\Slides\Data\SlidesErrorCode;
use Vaulter\Slides\Data\SlidesProblem;

/**
 * Projects a Deck strictly by role (`presenter` or `audience`) and builds search/AI outlines.
 *
 * Security invariant: `audience` projections NEVER emit speaker notes, hidden slides,
 * sourceIndex, animations, slide.unsupportedParts, deck.unsupportedParts, or
 * unsupported_animation warnings.
 */
#[Api(since: '1.0')]
final readonly class DeckProjector
{
    /**
     * @param  array<string, mixed> $deck
     * @return array<string, mixed>
     */
    public function projectForRole(array $deck, string $role): array
    {
        if ($role !== 'presenter' && $role !== 'audience') {
            throw new SlidesProblem(SlidesErrorCode::InvalidRequest, 'role must be either "presenter" or "audience".');
        }

        $slidesRaw = is_array($deck['slides'] ?? null) ? $deck['slides'] : [];

        if ($role === 'audience') {
            $visibleSlides = [];
            foreach ($slidesRaw as $slide) {
                if (!is_array($slide) || ($slide['hidden'] ?? false) === true) {
                    continue;
                }
                $audienceIndex = count($visibleSlides);
                $projected = [
                    'slideId' => $slide['slideId'] ?? '',
                    'audienceIndex' => $audienceIndex,
                    'displayIndex' => $audienceIndex,
                    'background' => is_array($slide['background'] ?? null) ? $slide['background'] : ['kind' => 'none'],
                    'shapes' => $this->sortShapes(is_array($slide['shapes'] ?? null) ? $slide['shapes'] : []),
                ];
                if (is_string($slide['layout'] ?? null) && $slide['layout'] !== '') {
                    $projected['layout'] = $slide['layout'];
                }
                $visibleSlides[] = $projected;
            }

            return [
                'role' => 'audience',
                'deckId' => $deck['deckId'] ?? '',
                'revision' => $deck['revision'] ?? '',
                'title' => $deck['title'] ?? '',
                'slideWidth' => $deck['slideWidth'] ?? 1280,
                'slideHeight' => $deck['slideHeight'] ?? 720,
                'slides' => $visibleSlides,
            ];
        }

        $presenterSlides = [];
        foreach (array_values($slidesRaw) as $sourceIndex => $slide) {
            if (!is_array($slide)) {
                continue;
            }
            $projected = [
                'slideId' => $slide['slideId'] ?? '',
                'sourceIndex' => $sourceIndex,
                'displayIndex' => $sourceIndex,
                'hidden' => (bool) ($slide['hidden'] ?? false),
                'notes' => is_string($slide['notes'] ?? null) ? $slide['notes'] : '',
                'background' => is_array($slide['background'] ?? null) ? $slide['background'] : ['kind' => 'none'],
                'shapes' => $this->sortShapes(is_array($slide['shapes'] ?? null) ? $slide['shapes'] : []),
            ];
            if (is_string($slide['layout'] ?? null) && $slide['layout'] !== '') {
                $projected['layout'] = $slide['layout'];
            }
            if (is_array($slide['animations'] ?? null) && $slide['animations'] !== []) {
                $projected['animations'] = $slide['animations'];
            }
            if (is_array($slide['unsupportedParts'] ?? null) && $slide['unsupportedParts'] !== []) {
                $projected['unsupportedParts'] = $slide['unsupportedParts'];
            }
            $presenterSlides[] = $projected;
        }

        $result = [
            'role' => 'presenter',
            'deckId' => $deck['deckId'] ?? '',
            'revision' => $deck['revision'] ?? '',
            'title' => $deck['title'] ?? '',
            'sourceFormat' => $deck['sourceFormat'] ?? 'pptx',
            'slideWidth' => $deck['slideWidth'] ?? 1280,
            'slideHeight' => $deck['slideHeight'] ?? 720,
            'slides' => $presenterSlides,
        ];
        if (is_array($deck['unsupportedParts'] ?? null) && $deck['unsupportedParts'] !== []) {
            $result['unsupportedParts'] = $deck['unsupportedParts'];
        }

        return $result;
    }

    /**
     * Builds the full presenter-side outline summary and concatenated notes index text for `v_slides_projections`.
     *
     * @param  array<string, mixed>                                                                                            $deck
     * @return array{slide_count: int, hidden_slide_count: int, outline: list<array<string, mixed>>, notes_index_text: string}
     */
    public function buildProjectionSummary(array $deck): array
    {
        $slidesRaw = is_array($deck['slides'] ?? null) ? array_values($deck['slides']) : [];
        $outline = [];
        $notesParts = [];
        $hiddenCount = 0;

        foreach ($slidesRaw as $index => $slide) {
            if (!is_array($slide)) {
                continue;
            }
            $hidden = ($slide['hidden'] ?? false) === true;
            if ($hidden) {
                $hiddenCount++;
            }
            $notes = is_string($slide['notes'] ?? null) ? $slide['notes'] : '';
            if (trim($notes) !== '') {
                $notesParts[] = trim($notes);
            }
            $shapes = is_array($slide['shapes'] ?? null) ? $slide['shapes'] : [];
            $textFragments = [];
            $shapeCount = $this->collectTextAndCount($shapes, $textFragments);

            $outline[] = [
                'slide_id' => is_string($slide['slideId'] ?? null) ? $slide['slideId'] : '',
                'index' => $index,
                'hidden' => $hidden,
                'layout' => is_string($slide['layout'] ?? null) ? $slide['layout'] : null,
                'title' => $textFragments[0] ?? '',
                'text_excerpt' => implode("\n", $textFragments),
                'shape_count' => $shapeCount,
                'notes' => $notes,
            ];
        }

        return [
            'slide_count' => count($outline),
            'hidden_slide_count' => $hiddenCount,
            'outline' => $outline,
            'notes_index_text' => implode("\n\n", $notesParts),
        ];
    }

    /**
     * Filters stored outline entries by role so audience never sees hidden slides or speaker notes.
     *
     * @param  list<array<string, mixed>> $outline
     * @return list<array<string, mixed>>
     */
    public function filterOutlineForRole(array $outline, string $role): array
    {
        if ($role !== 'presenter' && $role !== 'audience') {
            throw new SlidesProblem(SlidesErrorCode::InvalidRequest, 'role must be either "presenter" or "audience".');
        }
        if ($role === 'presenter') {
            return $outline;
        }

        $visible = [];
        foreach ($outline as $entry) {
            if (($entry['hidden'] ?? false) === true) {
                continue;
            }
            $visible[] = [
                'slide_id' => $entry['slide_id'] ?? '',
                'audience_index' => count($visible),
                'layout' => $entry['layout'] ?? null,
                'title' => $entry['title'] ?? '',
                'text_excerpt' => $entry['text_excerpt'] ?? '',
                'shape_count' => $entry['shape_count'] ?? 0,
            ];
        }

        return $visible;
    }

    /**
     * @param  array<array-key, mixed>    $shapes
     * @return list<array<string, mixed>>
     */
    private function sortShapes(array $shapes): array
    {
        $normalized = [];
        foreach ($shapes as $shape) {
            if (!is_array($shape)) {
                continue;
            }
            /** @var array<string, mixed> $typed */
            $typed = $shape;
            if (($typed['kind'] ?? null) === 'group' && is_array($typed['children'] ?? null)) {
                $typed['children'] = $this->sortShapes($typed['children']);
            }
            $normalized[] = $typed;
        }

        usort($normalized, static function (array $a, array $b): int {
            $orderA = is_numeric($a['layerOrder'] ?? null) ? (float) $a['layerOrder'] : 0.0;
            $orderB = is_numeric($b['layerOrder'] ?? null) ? (float) $b['layerOrder'] : 0.0;
            if ($orderA !== $orderB) {
                return $orderA <=> $orderB;
            }
            $idA = is_string($a['shapeId'] ?? null) ? $a['shapeId'] : '';
            $idB = is_string($b['shapeId'] ?? null) ? $b['shapeId'] : '';

            return strcmp($idA, $idB);
        });

        return $normalized;
    }

    /**
     * @param array<array-key, mixed> $shapes
     * @param list<string>            $textFragments
     */
    private function collectTextAndCount(array $shapes, array &$textFragments): int
    {
        $count = 0;
        foreach ($shapes as $shape) {
            if (!is_array($shape)) {
                continue;
            }
            $count++;
            $kind = $shape['kind'] ?? null;
            if ($kind === 'text' && is_array($shape['runs'] ?? null)) {
                $line = '';
                foreach ($shape['runs'] as $run) {
                    if (is_array($run) && is_string($run['text'] ?? null)) {
                        $line .= $run['text'];
                    }
                }
                if (trim($line) !== '') {
                    $textFragments[] = trim($line);
                }
            } elseif ($kind === 'table' && is_array($shape['cells'] ?? null)) {
                foreach ($shape['cells'] as $cell) {
                    if (is_array($cell) && is_string($cell['text'] ?? null) && trim($cell['text']) !== '') {
                        $textFragments[] = trim($cell['text']);
                    }
                }
            } elseif ($kind === 'chart' && is_string($shape['title'] ?? null) && trim($shape['title']) !== '') {
                $textFragments[] = trim($shape['title']);
            } elseif ($kind === 'group' && is_array($shape['children'] ?? null)) {
                $count += $this->collectTextAndCount($shape['children'], $textFragments);
            }
        }

        return $count;
    }
}
