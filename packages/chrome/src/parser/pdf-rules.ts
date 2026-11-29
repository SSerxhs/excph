import { AnnotationMode, OPS, Util } from 'pdfjs-dist/legacy/build/pdf.mjs';
import type { PDFPageProxy } from 'pdfjs-dist';

type AxisRule = { position: number; from: number; to: number };
export type PdfRules = { horizontal: AxisRule[]; vertical: AxisRule[] };
export type PdfSampleBox = {
    left: number;
    divider: number;
    right: number;
    edges: number[];
};

const tolerance = 1;
const near = (a: number, b: number) => Math.abs(a - b) <= tolerance;

export const readPdfRules = async (page: PDFPageProxy): Promise<PdfRules> => {
    const { fnArray, argsArray } = await page.getOperatorList({
        annotationMode: AnnotationMode.DISABLE,
    });
    const rules: PdfRules = { horizontal: [], vertical: [] };
    const transforms: number[][] = [];
    let matrix = [1, 0, 0, 1, 0, 0];

    const addLine = (x1: number, y1: number, x2: number, y2: number) => {
        const [left, top] = Util.applyTransform([x1, y1], matrix);
        const [right, bottom] = Util.applyTransform([x2, y2], matrix);
        if (near(top, bottom) && Math.abs(right - left) > 4) {
            rules.horizontal.push({
                position: (top + bottom) / 2,
                from: Math.min(left, right),
                to: Math.max(left, right),
            });
        } else if (near(left, right) && Math.abs(bottom - top) > 4) {
            rules.vertical.push({
                position: (left + right) / 2,
                from: Math.min(top, bottom),
                to: Math.max(top, bottom),
            });
        }
    };

    for (let index = 0; index < fnArray.length; index += 1) {
        const op = fnArray[index];
        const args = argsArray[index];
        switch (op) {
            case OPS.save:
            case OPS.paintFormXObjectBegin:
                transforms.push(matrix);
                if (op === OPS.paintFormXObjectBegin && args[0])
                    matrix = Util.transform(matrix, args[0]);
                break;
            case OPS.restore:
            case OPS.paintFormXObjectEnd:
                matrix = transforms.pop() ?? matrix;
                break;
            case OPS.transform:
                matrix = Util.transform(matrix, args);
                break;
            case OPS.constructPath: {
                const paint = fnArray[index + 1];
                const stroke =
                    paint === OPS.stroke || paint === OPS.closeStroke;
                const fill = paint === OPS.fill || paint === OPS.eoFill;
                if (!stroke && !fill) break;
                const [commands, points] = args;
                // Ignore curved or compound artwork. Only simple painted
                // paths can provide evidence of a complete sample box.
                if (commands.length === 1 && commands[0] === OPS.rectangle) {
                    const [x, y, w, h] = points;
                    if (stroke) {
                        addLine(x, y, x + w, y);
                        addLine(x, y + h, x + w, y + h);
                        addLine(x, y, x, y + h);
                        addLine(x + w, y, x + w, y + h);
                    } else if (Math.abs(h) <= tolerance) {
                        addLine(x, y + h / 2, x + w, y + h / 2);
                    } else if (Math.abs(w) <= tolerance) {
                        addLine(x + w / 2, y, x + w / 2, y + h);
                    }
                } else if (
                    stroke &&
                    commands[0] === OPS.moveTo &&
                    Array.from(commands as ArrayLike<number>)
                        .slice(1)
                        .every((command) => command === OPS.lineTo)
                ) {
                    for (let p = 2; p < points.length; p += 2)
                        addLine(
                            points[p - 2],
                            points[p - 1],
                            points[p],
                            points[p + 1],
                        );
                    if (paint === OPS.closeStroke)
                        addLine(
                            points[points.length - 2],
                            points[points.length - 1],
                            points[0],
                            points[1],
                        );
                }
                if (rules.horizontal.length + rules.vertical.length > 1024)
                    return { horizontal: [], vertical: [] };
                break;
            }
        }
    }
    return rules;
};

type Heading = { x: number; y: number; width: number; height: number };

export const findPdfSampleBox = (
    rules: PdfRules,
    input: Heading,
    output: Heading,
): PdfSampleBox | undefined => {
    const height = Math.max(input.height, output.height, 3);
    const tops = rules.horizontal
        .filter(
            ({ position, from, to }) =>
                position <= Math.min(input.y, output.y) + tolerance &&
                position >= Math.max(input.y, output.y) - height * 1.25 &&
                from >= input.x - height * 1.5 &&
                from <= input.x + tolerance &&
                to >= output.x + output.width - tolerance,
        )
        .sort((a, b) => b.position - a.position);

    for (const top of tops) {
        const { from: left, to: right } = top;
        const dividers = rules.vertical.filter(
            ({ position, to }) =>
                near(to, top.position) &&
                position >= input.x + input.width - tolerance &&
                position > left + tolerance &&
                position < right - tolerance &&
                Math.abs(position - output.x) <= height * 1.5,
        );
        if (dividers.length === 0) continue;
        const divider = dividers.reduce((best, rule) =>
            Math.abs(rule.position - output.x) <
            Math.abs(best.position - output.x)
                ? rule
                : best,
        ).position;
        const rowEdges = rules.horizontal
            .filter(
                ({ position, from, to }) =>
                    position < top.position - tolerance &&
                    near(from, left) &&
                    near(to, right),
            )
            .sort((a, b) => b.position - a.position);
        const edges = [top.position];
        for (const { position } of rowEdges) {
            const previous = edges[edges.length - 1];
            if (near(position, previous)) continue;
            if (
                ![left, divider, right].every((x) =>
                    rules.vertical.some(
                        (line) =>
                            near(line.position, x) &&
                            line.from <= position + tolerance &&
                            line.to >= previous - tolerance,
                    ),
                )
            )
                break;
            edges.push(position);
        }
        if (edges.length > 1) return { left, divider, right, edges };
    }
};
