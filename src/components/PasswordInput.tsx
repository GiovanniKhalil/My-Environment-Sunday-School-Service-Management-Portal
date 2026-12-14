import React, { useState } from 'react';
import { Eye, EyeOff } from 'lucide-react';

interface PasswordInputProps extends Omit<React.InputHTMLAttributes<HTMLInputElement>, 'type'> {
  wrapperClassName?: string;
  buttonClassName?: string;
  iconClassName?: string;
  defaultVisible?: boolean;
}

export const PasswordInput: React.FC<PasswordInputProps> = ({
  className = 'w-full min-h-[44px] bg-[#FAF6EE] border border-[#EAE0D5] focus:border-[#7A1523] focus:outline-none rounded-xl pr-3.5 pl-10 py-2.5 text-sm text-left font-mono',
  wrapperClassName = 'relative w-full min-w-0',
  buttonClassName = 'absolute left-2.5 top-1/2 -translate-y-1/2 p-1.5 rounded-lg text-[#755953] hover:text-[#7A1523] hover:bg-[#FAF6EE]/80 cursor-pointer flex items-center justify-center',
  iconClassName = 'w-4 h-4',
  defaultVisible = false,
  dir = 'ltr',
  ...rest
}) => {
  const [visible, setVisible] = useState(defaultVisible);

  return (
    <div className={wrapperClassName}>
      <input
        {...rest}
        dir={dir}
        type={visible ? 'text' : 'password'}
        className={className}
      />
      <button
        type="button"
        onClick={() => setVisible((prev) => !prev)}
        aria-label={visible ? 'إخفاء كلمة المرور' : 'إظهار كلمة المرور'}
        title={visible ? 'إخفاء كلمة المرور' : 'إظهار كلمة المرور'}
        className={buttonClassName}
      >
        {visible ? <EyeOff className={iconClassName} /> : <Eye className={iconClassName} />}
      </button>
    </div>
  );
};
