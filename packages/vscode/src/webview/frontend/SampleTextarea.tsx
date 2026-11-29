import React, {
    forwardRef,
    useCallback,
    useEffect,
    useLayoutEffect,
    useRef,
} from 'react';
import { sampleLineGroups, type SampleLineGroups } from '@cph/protocol';

type Props = React.ComponentPropsWithoutRef<'textarea'> & {
    groups?: SampleLineGroups;
    minRows?: number;
    maxRows?: number;
    onHeightChange?: (height: number, meta: { rowHeight: number }) => void;
};

const paintGroups = (node: HTMLTextAreaElement, groups?: SampleLineGroups) => {
    const valid = sampleLineGroups(groups, node.value);
    if (!valid || new Set(valid.groups).size < 2) {
        node.style.backgroundImage = '';
        node.style.backgroundSize = '';
        return;
    }
    const computed = window.getComputedStyle(node);
    const mirror = document.createElement('div');
    mirror.setAttribute('aria-hidden', 'true');
    Object.assign(mirror.style, {
        position: 'fixed',
        visibility: 'hidden',
        pointerEvents: 'none',
        left: '-100000px',
        top: '0',
        boxSizing: 'content-box',
        padding: '0',
        border: '0',
        margin: '0',
        width: `${Math.max(1, node.clientWidth - parseFloat(computed.paddingLeft) - parseFloat(computed.paddingRight))}px`,
    });
    for (const key of [
        'fontFamily',
        'fontSize',
        'fontWeight',
        'fontStyle',
        'fontVariantLigatures',
        'lineHeight',
        'letterSpacing',
        'wordSpacing',
        'tabSize',
        'textIndent',
        'whiteSpace',
        'wordBreak',
        'overflowWrap',
        'direction',
        'unicodeBidi',
        'textTransform',
    ] as const)
        mirror.style[key] = computed[key];
    const lines = valid.text.split('\n');
    const blocks: { element: HTMLDivElement; group: number }[] = [];
    let start = 0;
    while (start < valid.groups.length) {
        const group = valid.groups[start];
        let end = start + 1;
        while (end < valid.groups.length && valid.groups[end] === group) end++;
        const element = document.createElement('div');
        const text = lines.slice(start, end).join('\n');
        // A zero-width sentinel keeps a trailing empty logical line measurable.
        element.textContent =
            !text || text.endsWith('\n') ? text + '\u200b' : text;
        mirror.appendChild(element);
        blocks.push({ element, group });
        start = end;
    }
    document.body.appendChild(mirror);
    try {
        let top = 0;
        const stops = blocks.map(({ element, group }) => {
            const bottom = top + element.getBoundingClientRect().height;
            const color =
                group === 0
                    ? 'transparent'
                    : group % 2
                      ? 'var(--sample-group-odd)'
                      : 'var(--sample-group-even)';
            const stop = `${color} ${top}px ${bottom}px`;
            top = bottom;
            return stop;
        });
        stops.push(`transparent ${top}px`);
        node.style.backgroundImage = `linear-gradient(to bottom, ${stops.join(', ')})`;
        node.style.backgroundSize = `100% ${top}px`;
    } finally {
        mirror.remove();
    }
};

/** Paint behind the native editor so selection, copying and editing stay native. */
export default forwardRef<HTMLTextAreaElement, Props>(function SampleTextarea(
    {
        groups,
        style,
        onScroll,
        onChange,
        onHeightChange,
        minRows = 1,
        maxRows = 14,
        ...props
    },
    ref,
) {
    const field = useRef<HTMLTextAreaElement | null>(null);
    const frame = useRef<number>();
    const previousHeight = useRef<number>();
    const latest = useRef({
        onScroll,
        onChange,
        onHeightChange,
        groups,
        minRows,
        maxRows,
    });
    latest.current = {
        onScroll,
        onChange,
        onHeightChange,
        groups,
        minRows,
        maxRows,
    };
    const syncLayout = useCallback(() => {
        window.cancelAnimationFrame(frame.current ?? 0);
        frame.current = window.requestAnimationFrame(() => {
            const node = field.current;
            if (!node || node.offsetParent === null) return;
            const computed = window.getComputedStyle(node);
            const border =
                parseFloat(computed.borderTopWidth) +
                parseFloat(computed.borderBottomWidth);
            const padding =
                parseFloat(computed.paddingTop) +
                parseFloat(computed.paddingBottom);
            const rowHeight = parseFloat(computed.lineHeight);
            const scrollTop = node.scrollTop;
            // Measure the real wrapping editor at full width, without a stale
            // vertical scrollbar narrowing a value that now fits completely.
            node.style.overflowY = 'hidden';
            node.style.setProperty('height', '0px', 'important');
            const boxHeight = Math.max(
                latest.current.minRows * rowHeight + padding + border,
                Math.min(
                    node.scrollHeight + border,
                    latest.current.maxRows * rowHeight + padding + border,
                ),
            );
            const height =
                boxHeight -
                (computed.boxSizing === 'border-box' ? 0 : padding + border);
            node.style.setProperty(
                'height',
                `${Math.ceil(height)}px`,
                'important',
            );
            node.style.overflowY =
                node.scrollHeight > node.clientHeight + 1 ? 'auto' : 'hidden';
            node.scrollTop = scrollTop;
            node.style.setProperty(
                '--sample-scroll-top',
                `${node.scrollTop}px`,
            );
            paintGroups(node, latest.current.groups);
            if (previousHeight.current !== height) {
                previousHeight.current = height;
                latest.current.onHeightChange?.(height, { rowHeight });
            }
        });
    }, []);
    const assignRef = useCallback(
        (node: HTMLTextAreaElement | null) => {
            field.current = node;
            if (typeof ref === 'function') ref(node);
            else if (ref) ref.current = node;
        },
        [ref],
    );
    useLayoutEffect(syncLayout, [
        props.value,
        groups,
        minRows,
        maxRows,
        syncLayout,
    ]);
    useEffect(() => {
        window.addEventListener('focus', syncLayout);
        window.addEventListener('blur', syncLayout);
        document.addEventListener('focusout', syncLayout);
        document.addEventListener('visibilitychange', syncLayout);
        window.addEventListener('resize', syncLayout);
        document.fonts?.addEventListener('loadingdone', syncLayout);
        let width = -1;
        const observer =
            typeof ResizeObserver === 'undefined'
                ? undefined
                : new ResizeObserver(([entry]) => {
                      if (entry && entry.contentRect.width !== width) {
                          width = entry.contentRect.width;
                          syncLayout();
                      }
                  });
        if (field.current) observer?.observe(field.current);
        return () => {
            window.cancelAnimationFrame(frame.current ?? 0);
            observer?.disconnect();
            window.removeEventListener('focus', syncLayout);
            window.removeEventListener('blur', syncLayout);
            document.removeEventListener('focusout', syncLayout);
            document.removeEventListener('visibilitychange', syncLayout);
            window.removeEventListener('resize', syncLayout);
            document.fonts?.removeEventListener('loadingdone', syncLayout);
        };
    }, [syncLayout]);
    const handleChange = useCallback<NonNullable<Props['onChange']>>(
        (event) => {
            latest.current.onChange?.(event);
            syncLayout();
        },
        [syncLayout],
    );
    const handleScroll = useCallback<NonNullable<Props['onScroll']>>(
        (event) => {
            event.currentTarget.style.setProperty(
                '--sample-scroll-top',
                `${event.currentTarget.scrollTop}px`,
            );
            latest.current.onScroll?.(event);
        },
        [],
    );
    const valid = sampleLineGroups(groups, String(props.value ?? ''));
    const grouped = valid && new Set(valid.groups).size > 1;

    return (
        <textarea
            {...props}
            ref={assignRef}
            wrap="soft"
            data-sample-groups={grouped ? 'true' : undefined}
            style={style}
            onChange={handleChange}
            onScroll={handleScroll}
        />
    );
});
