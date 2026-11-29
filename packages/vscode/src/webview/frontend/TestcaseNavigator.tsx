import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Case, LocalRunState } from '../../types';
import { testcaseStatus, testcaseStatusLabel } from '../localRunView';
import {
    closestTestcaseSlot,
    previewTestcaseOrder,
    type TestcaseSlot,
} from '../testcaseDrag';

type DragPreview = {
    sourceId: number;
    ids: number[];
    order: number[];
    slots: TestcaseSlot[];
};

export default function TestcaseNavigator(props: {
    cases: Case[];
    selectedId: number | undefined;
    select: (id: number) => void;
    localRun: LocalRunState;
    busy: boolean;
    add: () => void;
    moveCase: (sourceId: number, targetId: number, after: boolean) => void;
}) {
    const navigator = useRef<HTMLDivElement>(null);
    const previousRects = useRef<Map<string, DOMRect>>();
    const animations = useRef(new Set<Animation>());
    const drag = useRef<DragPreview>();
    const [preview, setPreview] = useState<DragPreview>();
    const previewIndices = useMemo(() => new Map(
        preview?.order.map((id, index) => [id, index]) ?? [],
    ), [preview]);

    const captureRects = () => {
        const buttons = Array.from(
            navigator.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]') ?? [],
        );
        previousRects.current = window.matchMedia?.(
            '(prefers-reduced-motion: reduce)',
        ).matches ? undefined : new Map(buttons.map((button) => [
            button.id, button.getBoundingClientRect(),
        ]));
        for (const animation of animations.current) animation.cancel();
        animations.current.clear();
    };
    const endPreview = () => {
        if (!drag.current) return;
        captureRects();
        drag.current = undefined;
        setPreview(undefined);
    };

    // Settle a drop/cancel from its last visible position. Drag previews use CSS.
    useLayoutEffect(() => {
        const previous = previousRects.current;
        previousRects.current = undefined;
        if (!previous || !navigator.current) return;
        const moves = Array.from(
            navigator.current.querySelectorAll<HTMLButtonElement>('[role="tab"]'),
        ).flatMap((button) => {
            const before = previous.get(button.id);
            if (!before || typeof button.animate !== 'function') return [];
            const after = button.getBoundingClientRect();
            const x = before.left - after.left;
            const y = before.top - after.top;
            return x || y ? [{ button, x, y }] : [];
        });
        for (const { button, x, y } of moves) {
            const animation = button.animate(
                [
                    { transform: `translate(${x}px, ${y}px)` },
                    { transform: 'translate(0, 0)' },
                ],
                { duration: 180, easing: 'ease-out' },
            );
            animations.current.add(animation);
            const forget = () => animations.current.delete(animation);
            animation.onfinish = forget;
            animation.oncancel = forget;
        }
    });
    useLayoutEffect(() => () => {
        for (const animation of animations.current) animation.cancel();
        animations.current.clear();
    }, []);
    useLayoutEffect(() => {
        const active = drag.current;
        if (active && (props.busy ||
            props.cases.length !== active.ids.length ||
            props.cases.some((item, index) => item.id !== active.ids[index]))) {
            endPreview();
        }
    }, [props.busy, props.cases]);
    useEffect(() => {
        const cancel = () => endPreview();
        window.addEventListener('resize', cancel);
        return () => window.removeEventListener('resize', cancel);
    }, []);

    const selectWithKeyboard = (event: React.KeyboardEvent, index: number) => {
        const last = props.cases.length - 1;
        const next =
            event.key === 'Home'
                ? 0
                : event.key === 'End'
                  ? last
                  : event.key === 'ArrowRight' || event.key === 'ArrowDown'
                    ? (index + 1) % (last + 1)
                    : event.key === 'ArrowLeft' || event.key === 'ArrowUp'
                      ? (index + last) % (last + 1)
                      : undefined;
        if (next === undefined) return;
        event.preventDefault();
        event.stopPropagation();
        props.select(props.cases[next].id);
        document
            .getElementById(`testcase-tab-${props.cases[next].id}`)
            ?.focus();
    };

    return (
        <div
            ref={navigator}
            className="testcase-navigator"
            role="tablist"
            aria-label="测试点"
            data-drag-preview={preview ? 'true' : undefined}
            onDragOver={(event) => {
                const active = drag.current;
                if (!active || props.busy) return;
                event.preventDefault();
                event.dataTransfer.dropEffect = 'move';
                const bounds = event.currentTarget.getBoundingClientRect();
                const index = closestTestcaseSlot(
                    active.slots, event.clientX - bounds.left, event.clientY - bounds.top,
                );
                if (index === undefined || active.order[index] === active.sourceId) return;
                const next = {
                    ...active,
                    order: previewTestcaseOrder(active.ids, active.sourceId, index),
                };
                drag.current = next;
                setPreview(next);
            }}
            onDrop={(event) => {
                const active = drag.current;
                if (!active) return;
                event.preventDefault();
                const valid = !props.busy &&
                    event.dataTransfer.getData('application/x-excph-testcase') === String(active.sourceId) &&
                    props.cases.length === active.ids.length &&
                    props.cases.every((item, index) => item.id === active.ids[index]);
                endPreview();
                if (!valid) return;
                const index = active.order.indexOf(active.sourceId);
                if (index === active.ids.indexOf(active.sourceId)) return;
                props.moveCase(
                    active.sourceId,
                    active.order[index === 0 ? 1 : index - 1],
                    index !== 0,
                );
            }}
        >
            {props.cases.map((item, index) => {
                const number = previewIndices.get(item.id) ?? index;
                const from = preview?.slots[index];
                const to = preview?.slots[number];
                const status = testcaseStatus(item, props.localRun);
                const label = `测试点 ${number + 1}：${testcaseStatusLabel(
                    status,
                )}`;
                const selected = item.id === props.selectedId;
                return (
                    <button
                        key={item.id}
                        id={`testcase-tab-${item.id}`}
                        type="button"
                        role="tab"
                        className="testcase-tab"
                        aria-label={label}
                        title={`${label}；拖动可排序`}
                        aria-selected={selected}
                        aria-controls="testcase-panel"
                        tabIndex={selected ? 0 : -1}
                        data-verdict={status}
                        data-stderr-warning={status === 'AC' && Boolean(item.result?.stderr) ? 'true' : undefined}
                        data-dragging={preview?.sourceId === item.id ? 'true' : undefined}
                        style={from && to ? {
                            transform: `translate(${to.left - from.left}px, ${to.top - from.top}px)`,
                        } : undefined}
                        onClick={() => props.select(item.id)}
                        onKeyDown={(event) => selectWithKeyboard(event, index)}
                        draggable={!props.busy}
                        onDragStart={(event) => {
                            if (props.busy || !navigator.current) {
                                event.preventDefault();
                                return;
                            }
                            for (const animation of animations.current) animation.cancel();
                            animations.current.clear();
                            const bounds = navigator.current.getBoundingClientRect();
                            const slots = Array.from(
                                navigator.current.querySelectorAll<HTMLButtonElement>('[role="tab"]'),
                            ).map((button) => {
                                const rect = button.getBoundingClientRect();
                                return { left: rect.left - bounds.left, top: rect.top - bounds.top,
                                    width: rect.width, height: rect.height };
                            });
                            const ids = props.cases.map((test) => test.id);
                            const active = { sourceId: item.id, ids, order: ids, slots };
                            drag.current = active;
                            setPreview(active);
                            event.dataTransfer.effectAllowed = 'move';
                            event.dataTransfer.setData(
                                'application/x-excph-testcase',
                                String(item.id),
                            );
                        }}
                        onDragEnd={endPreview}
                    >
                        <span className="testcase-dot" aria-hidden="true">
                            <span key={number} className="testcase-number">
                                {number + 1}
                            </span>
                        </span>
                    </button>
                );
            })}
            <button
                type="button"
                className="testcase-tab testcase-add"
                title="新建测试点"
                aria-label="新建测试点"
                onClick={props.add}
            >
                <span className="testcase-dot" aria-hidden="true">
                    <svg width="14" height="14" viewBox="0 0 16 16" focusable="false">
                        <path d="M8 2v12M2 8h12" fill="none" stroke="currentColor" strokeWidth="2" />
                    </svg>
                </span>
            </button>
        </div>
    );
}
