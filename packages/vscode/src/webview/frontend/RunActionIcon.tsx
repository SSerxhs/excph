import React from 'react';

export default function RunActionIcon({ stopping = false }: { stopping?: boolean }) {
    return (
        <svg
            className="run-action-icon"
            data-run-action={stopping ? 'stop' : 'run'}
            width="16"
            height="16"
            viewBox="0 0 16 16"
            aria-hidden="true"
            focusable="false"
        >
            {stopping
                ? <rect x="3" y="3" width="10" height="10" rx="1" fill="currentColor" />
                : <path d="M4 2.5v11l9-5.5z" fill="currentColor" />}
        </svg>
    );
}
