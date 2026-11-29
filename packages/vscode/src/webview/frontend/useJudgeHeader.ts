import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { hiddenHeaderControls } from '../headerLayout';

export const useJudgeHeader = (checker: RefObject<HTMLDivElement>) => {
    const row = useRef<HTMLDivElement>(null);
    const timeout = useRef<HTMLLabelElement>(null);
    const passed = useRef<HTMLSpanElement>(null);
    const [hidden, setHidden] = useState(0);

    useLayoutEffect(() => {
        const header = row.current;
        const controls = [timeout.current, passed.current, checker.current];
        if (!header || controls.some((control) => !control) ||
            typeof header.getBoundingClientRect !== 'function') return;
        const elements = controls as HTMLElement[];
        const title = header.querySelector<HTMLElement>('.problem-name');
        const contents = title ? [title, ...elements] : elements;
        const measure = () => {
            const style = window.getComputedStyle(header);
            // Reserve the natural height of hidden controls too. Otherwise
            // hiding a taller control can remove the page scrollbar, widen
            // the row and show that control again on every animation frame.
            const minimumHeight = Math.ceil(
                Math.max(...contents.map((element) => element.getBoundingClientRect().height)) +
                (parseFloat(style.paddingTop) || 0) +
                (parseFloat(style.paddingBottom) || 0) +
                (parseFloat(style.borderTopWidth) || 0) +
                (parseFloat(style.borderBottomWidth) || 0),
            );
            if (header.style.minHeight !== `${minimumHeight}px`)
                header.style.minHeight = `${minimumHeight}px`;
            const available = header.clientWidth -
                (parseFloat(style.paddingLeft) || 0) -
                (parseFloat(style.paddingRight) || 0);
            const titleWidth = parseFloat(style.getPropertyValue('--header-title-min')) || 120;
            const gap = parseFloat(style.columnGap) || 0;
            // Hidden controls remain measurable outside the flex row.
            const widths = elements.map((element) => Math.ceil(element.getBoundingClientRect().width));
            setHidden(hiddenHeaderControls(available, titleWidth, widths, gap));
        };
        measure();
        if (typeof ResizeObserver === 'function') {
            const observer = new ResizeObserver(measure);
            for (const element of [header, ...contents]) observer.observe(element);
            return () => observer.disconnect();
        }
        window.addEventListener('resize', measure);
        return () => window.removeEventListener('resize', measure);
    }, [checker]);

    return { row, timeout, passed, hidden };
};
