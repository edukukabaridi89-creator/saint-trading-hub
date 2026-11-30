import { useRef } from 'react';
import { localize } from '@deriv-com/translations';
import { useApiBase } from '@/hooks/useApiBase';
import { tryOpenMarketingModal } from '@/nexus/marketing-mode';
import { LogoMark } from './LogoMark';
import './app-logo.scss';

export const AppLogo = () => {
    const { activeLoginid } = useApiBase();
    const tapCountRef = useRef(0);
    const lastTapTimeRef = useRef(0);

    const handleClick = (e: React.MouseEvent<HTMLAnchorElement>) => {
        const now = Date.now();
        if (now - lastTapTimeRef.current <= 1800) {
            tapCountRef.current += 1;
        } else {
            tapCountRef.current = 1;
        }
        lastTapTimeRef.current = now;

        if (tapCountRef.current >= 5) {
            tapCountRef.current = 0;
            lastTapTimeRef.current = 0;
            if (tryOpenMarketingModal(activeLoginid)) {
                e.preventDefault();
            }
        }
    };

    return (
        <a href='/' className='app-header__logo' aria-label={localize('Home')} onClick={handleClick}>
            <LogoMark height={32} />
        </a>
    );
};
