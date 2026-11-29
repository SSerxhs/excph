import React, { useEffect, useRef, useState } from 'react';
import TextareaAutosize from 'react-textarea-autosize';
import type { OutputHighlight } from '../../utils/outputComparison';

const MAX_DISPLAY_LENGTH = 100_000;

export function OutputField(props: {
    value: string;
    highlights?: OutputHighlight[];
    readOnly?: boolean;
    label: string;
    className: string;
    onChange?: (value: string) => void;
}) {
    const textarea = useRef<HTMLTextAreaElement>(null);
    const backdrop = useRef<HTMLPreElement>(null);
    const [height, setHeight] = useState(84);
    const value = props.readOnly
        ? props.value.slice(0, MAX_DISPLAY_LENGTH)
        : props.value;
    const sync = () => {
        const input = textarea.current;
        const mirror = backdrop.current;
        if (!input || !mirror) return;
        if (input.clientWidth)
            mirror.style.width = `${input.clientWidth + 2}px`;
        mirror.scrollTop = input.scrollTop;
        mirror.scrollLeft = input.scrollLeft;
    };
    useEffect(() => {
        sync();
        if (typeof ResizeObserver === 'undefined' || !textarea.current) return;
        const observer = new ResizeObserver(sync);
        observer.observe(textarea.current);
        return () => observer.disconnect();
    }, [value]);
    const contents: React.ReactNode[] = [];
    let offset = 0;
    for (const [index, range] of (props.highlights ?? []).entries()) {
        if (range.start < offset || range.start > value.length) continue;
        const end = Math.min(range.end, value.length);
        contents.push(value.slice(offset, range.start));
        const marked = value.slice(range.start, end);
        const blank = !marked || /^[ \t\r\n]+$/.test(marked);
        contents.push(
            <mark key={index} className={blank ? 'empty-highlight' : undefined}>
                {blank ? '\u200b' : marked}
            </mark>,
        );
        if (blank) contents.push(marked);
        offset = end;
    }
    contents.push(value.slice(offset), '\n');
    return (
        <div className="output-field">
            <div className="highlighted-output" style={{ minHeight: height }}>
                <pre ref={backdrop} aria-hidden="true">
                    {contents}
                </pre>
                <TextareaAutosize
                    ref={textarea}
                    className={`selectable ${props.className}`}
                    aria-label={props.label}
                    value={value}
                    readOnly={props.readOnly}
                    onChange={(event) => props.onChange?.(event.target.value)}
                    onScroll={sync}
                    onHeightChange={(next) => {
                        if (Number.isFinite(next))
                            setHeight(Math.max(84, Math.min(250, next)));
                        sync();
                    }}
                />
            </div>
            {value.length < props.value.length && (
                <small className="output-limit">
                    [Truncated: {value.length} / {props.value.length}]
                </small>
            )}
        </div>
    );
}
