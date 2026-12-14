import React, { useState } from 'react';
import {
  Download,
  PlusSquare,
  Share,
  Smartphone,
  WifiOff,
  X,
} from 'lucide-react';
import { useOnlineStatus, usePWAInstall } from '../hooks/usePWAInstall';
import { DEFAULT_PLATFORM_EMBLEM } from '../utils/api';

const DISMISS_STORAGE_KEY = 'el_kedma_pwa_banner_dismissed';

interface IOSInstallModalProps {
  open: boolean;
  onClose: () => void;
}

const IOSInstallGuideModal: React.FC<IOSInstallModalProps> = ({ open, onClose }) => {
  if (!open) return null;

  return (
    <div
      className="fixed inset-0 w-full h-full z-50 bg-black/50 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="ios-install-title"
    >
      <div className="bg-[#FFFDF9] border border-[#EAE0D5] rounded-3xl w-full max-w-[calc(100vw-24px)] sm:max-w-md mx-auto overflow-x-hidden p-4 sm:p-6 space-y-5 shadow-xl">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <img
              src={DEFAULT_PLATFORM_EMBLEM}
              alt="شعار مدارس الأحد"
              className="w-11 h-11 rounded-2xl border border-[#EAE0D5] shrink-0"
            />
            <div>
              <h3 id="ios-install-title" className="text-base font-extrabold text-[#2C1813]">
                تثبيت التطبيق على iPhone / iPad
              </h3>
              <p className="text-xs text-[#755953]">
                افتح المنصة مباشرة من الشاشة الرئيسية بدون شريط المتصفح
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-xl hover:bg-[#FAF6EE] text-[#755953] cursor-pointer shrink-0"
            aria-label="إغلاق"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="space-y-3">
          <div className="flex items-center gap-3 p-3.5 rounded-2xl bg-[#FAF6EE] border border-[#EAE0D5]">
            <div className="w-9 h-9 rounded-xl bg-[#FDF2F4] text-[#7A1523] flex items-center justify-center shrink-0">
              <Share className="w-5 h-5" />
            </div>
            <div className="text-xs sm:text-sm text-[#2C1813] leading-relaxed">
              <span className="font-extrabold text-[#7A1523]">١.</span> اضغط على زر{' '}
              <strong className="font-extrabold">المشاركة (Share)</strong> في شريط سفاري بالأسفل.
            </div>
          </div>

          <div className="flex items-center gap-3 p-3.5 rounded-2xl bg-[#FAF6EE] border border-[#EAE0D5]">
            <div className="w-9 h-9 rounded-xl bg-[#FBF2D8] text-[#A46714] flex items-center justify-center shrink-0">
              <PlusSquare className="w-5 h-5" />
            </div>
            <div className="text-xs sm:text-sm text-[#2C1813] leading-relaxed">
              <span className="font-extrabold text-[#A46714]">٢.</span> مرّر للأسفل واختر{' '}
              <strong className="font-extrabold">«إضافة إلى الشاشة الرئيسية»</strong> (Add to Home Screen).
            </div>
          </div>
        </div>

        <button
          type="button"
          onClick={onClose}
          className="w-full py-2.5 rounded-xl bg-[#7A1523] hover:bg-[#620F1B] text-white text-xs sm:text-sm font-bold transition-colors cursor-pointer"
        >
          فهمت، إغلاق
        </button>
      </div>
    </div>
  );
};

export const PWAInstallButton: React.FC<{ className?: string }> = ({ className = '' }) => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  if (isInstalled || (!isInstallable && !isIOS)) {
    return null;
  }

  const handleClick = () => {
    if (isInstallable) {
      void install();
    } else if (isIOS) {
      setShowIOSGuide(true);
    }
  };

  return (
    <>
      <button
        type="button"
        onClick={handleClick}
        className={`inline-flex items-center justify-center gap-2 px-3.5 py-2 rounded-xl bg-[#FBF2D8] hover:bg-[#F6DF92]/70 border border-[#D4AF37]/50 text-[#2C1813] text-xs font-extrabold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${className}`}
      >
        <Smartphone className="w-4 h-4 text-[#7A1523] shrink-0" />
        <span>تثبيت التطبيق</span>
      </button>

      <IOSInstallGuideModal open={showIOSGuide} onClose={() => setShowIOSGuide(false)} />
    </>
  );
};

export const PWAInstallBanner: React.FC = () => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);
  const [dismissed, setDismissed] = useState<boolean>(() => {
    try {
      return sessionStorage.getItem(DISMISS_STORAGE_KEY) === '1';
    } catch {
      return false;
    }
  });

  if (isInstalled || (!isInstallable && !isIOS)) {
    return null;
  }

  const handleDismiss = () => {
    setDismissed(true);
    try {
      sessionStorage.setItem(DISMISS_STORAGE_KEY, '1');
    } catch {
      // ignore storage errors
    }
  };

  const handleInstallClick = () => {
    if (isInstallable) {
      void install();
    } else if (isIOS) {
      setShowIOSGuide(true);
    }
  };

  return (
    <>
      {!dismissed && (
        <div className="fixed bottom-3 inset-x-3 sm:inset-x-auto sm:left-4 sm:bottom-4 z-40 max-w-md mx-auto sm:mx-0">
          <div className="bg-[#FFFDF9]/95 backdrop-blur-md border border-[#D4AF37]/60 rounded-2xl p-3 sm:p-3.5 shadow-xl flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <img
                src={DEFAULT_PLATFORM_EMBLEM}
                alt="شعار مدارس الأحد"
                className="w-10 h-10 rounded-xl border border-[#EAE0D5] shrink-0"
              />
              <div className="min-w-0">
                <p className="text-xs font-extrabold text-[#2C1813] truncate">
                  تطبيق مدارس الأحد
                </p>
                <p className="text-[11px] text-[#755953] truncate">
                  ثبّت التطبيق للوصول السريع من شاشتك الرئيسية
                </p>
              </div>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={handleInstallClick}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-[#7A1523] hover:bg-[#620F1B] text-white text-xs font-bold transition-colors whitespace-nowrap cursor-pointer"
              >
                <Download className="w-3.5 h-3.5 shrink-0" />
                <span>تثبيت التطبيق</span>
              </button>
              <button
                type="button"
                onClick={handleDismiss}
                className="p-1.5 rounded-lg hover:bg-[#FAF6EE] text-[#755953] cursor-pointer"
                aria-label="إغلاق إشعار التثبيت"
                title="إغلاق"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>
      )}

      <IOSInstallGuideModal open={showIOSGuide} onClose={() => setShowIOSGuide(false)} />
    </>
  );
};

export const OfflineIndicator: React.FC = () => {
  const isOnline = useOnlineStatus();

  if (isOnline) return null;

  return (
    <div className="fixed top-18 left-1/2 -translate-x-1/2 z-50 inline-flex items-center gap-2 rounded-xl bg-[#A46714] px-3.5 py-2 text-xs font-bold text-white shadow-lg whitespace-nowrap">
      <WifiOff className="w-4 h-4 shrink-0" />
      <span>أنت غير متصل بالإنترنت حالياً</span>
    </div>
  );
};
