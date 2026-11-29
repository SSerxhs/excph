import React, { forwardRef } from 'react';

export default forwardRef<HTMLTextAreaElement, {
    path?: string;
    className: string;
    placeholder: string;
    autoFocus?: boolean;
    openFile: (path: string) => void;
}>(function DataFilePath({ path, className, placeholder, autoFocus, openFile }, ref) {
    return (
        <div className="data-file-field">
            <textarea
                className={className}
                value={path ?? ''}
                placeholder={placeholder}
                readOnly
                rows={2}
                spellCheck={false}
                autoFocus={autoFocus}
                ref={ref}
            />
            <button
                type="button"
                className="data-file-open"
                title="打开文件"
                aria-label="打开文件"
                disabled={!path}
                onClick={() => path && openFile(path)}
            >
                <i className="codicon codicon-go-to-file" aria-hidden="true"></i>
            </button>
        </div>
    );
});
