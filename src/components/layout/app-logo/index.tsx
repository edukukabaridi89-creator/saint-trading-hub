import { useRef } from 'react';
import { localize } from '@deriv-com/translations';
import { useApiBase } from '@/hooks/useApiBase';
import { tryOpenMarketingModal } from '@/nexus/marketing-mode';
import { LogoMark } from './LogoMark';
import './app-logo.scss';

const LONG_PRESS_MS = 600;

export const AppLogo = () => {
    const { activeLoginid } = useApiBase();
    const timerRef = useRef<number | null>(null);
    const longPressTriggeredRef = useRef(false);

    const clearPressTimer = () => {
        if (timerRef.current !== null) {
            window.clearTimeout(timerRef.current);
            timerRef.current = null;
        }
    };

    const handlePressStart = () => {
        longPressTriggeredRef.current = false;
        clearPressTimer();
        timerRef.current = window.setTimeout(() => {
            if (tryOpenMarketingModal(activeLoginid)) {
                longPressTriggeredRef.current = true;
            }
        }, LONG_PRESS_MS);
    };

    const handlePressEnd = () => {
        clearPressTimer();
    };

    const handleClick = (e: React.MouseEvent<HTMLAnchorElement>) => {
        clearPressTimer();
        if (longPressTriggeredRef.current) {
            e.preventDefault();
            longPressTriggeredRef.current = false;
        }
    };

    return (
        <a
            href='/'
            className='app-header__logo'
            aria-label={localize('Home')}
            onPointerDown={handlePressStart}
            onPointerUp={handlePressEnd}
            onPointerCancel={handlePressEnd}
            onPointerLeave={handlePressEnd}
            onClick={handleClick}
            onContextMenu={e => {
                if (longPressTriggeredRef.current || tryOpenMarketingModal(activeLoginid)) {
                    e.preventDefault();
                }
            }}
        >
            <LogoMark height={32} />
        </a>
    );
};
