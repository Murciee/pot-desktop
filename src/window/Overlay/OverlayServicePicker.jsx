import React from 'react';
import { MdCheck } from 'react-icons/md';

export function OverlayServicePicker({
    title,
    items,
    activeKey,
    toolbarAtBottom,
    toolbarTop,
    openBelowBottomToolbar,
    maxHeight = 200,
    onSelect,
    onClose,
}) {
    if (!Array.isArray(items) || items.length === 0) {
        return null;
    }

    const positionStyle = !toolbarAtBottom
        ? { top: 34, left: 4 }
        : openBelowBottomToolbar
          ? { top: toolbarTop + 34, left: 4 }
          : { bottom: 34, left: 4 };

    return (
        <>
            <div
                style={{
                    position: 'fixed',
                    inset: 0,
                    zIndex: 18,
                    background: 'transparent',
                }}
                onMouseDown={(e) => {
                    e.stopPropagation();
                    onClose?.();
                }}
            />
            <div
                role='listbox'
                aria-label={title}
                style={{
                    position: 'absolute',
                    ...positionStyle,
                    zIndex: 20,
                    minWidth: 168,
                    maxWidth: 'calc(100vw - 8px)',
                    width: 196,
                    maxHeight,
                    display: 'flex',
                    flexDirection: 'column',
                    background: 'rgba(24,24,27,0.96)',
                    border: '1px solid rgba(255,255,255,0.16)',
                    borderRadius: 6,
                    boxShadow: '0 8px 20px rgba(0,0,0,0.45)',
                    padding: 4,
                    boxSizing: 'border-box',
                    color: '#fff',
                    userSelect: 'none',
                }}
                onMouseDown={(e) => e.stopPropagation()}
            >
                <div
                    style={{
                        fontSize: 10,
                        lineHeight: '16px',
                        color: 'rgba(255,255,255,0.58)',
                        padding: '2px 6px 4px',
                        flex: '0 0 auto',
                        whiteSpace: 'nowrap',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                    }}
                >
                    {title}
                </div>
                <div
                    style={{
                        overflowY: 'auto',
                        overflowX: 'hidden',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 2,
                    }}
                >
                    {items.map((item) => {
                        const isActive = item.key === activeKey;
                        return (
                            <button
                                key={item.key}
                                type='button'
                                role='option'
                                aria-selected={isActive}
                                title={item.label}
                                className='overlay-picker-item'
                                onClick={() => onSelect?.(item.key)}
                                style={{
                                    width: '100%',
                                    height: 26,
                                    padding: '0 6px',
                                    border: 'none',
                                    borderRadius: 4,
                                    background: isActive ? 'rgba(56,189,248,0.24)' : 'transparent',
                                    color: '#fff',
                                    fontSize: 12,
                                    lineHeight: '26px',
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'space-between',
                                    gap: 6,
                                    cursor: 'pointer',
                                    textAlign: 'left',
                                    flex: '0 0 auto',
                                }}
                            >
                                <span
                                    style={{
                                        minWidth: 0,
                                        flex: '1 1 auto',
                                        overflow: 'hidden',
                                        textOverflow: 'ellipsis',
                                        whiteSpace: 'nowrap',
                                    }}
                                >
                                    {item.label}
                                </span>
                                {isActive && (
                                    <MdCheck
                                        size={14}
                                        style={{ flex: '0 0 auto', color: 'rgba(56,189,248,0.95)' }}
                                    />
                                )}
                            </button>
                        );
                    })}
                </div>
            </div>
        </>
    );
}
