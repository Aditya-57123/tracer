import { forwardRef, type ButtonHTMLAttributes, type CSSProperties, type HTMLAttributes, type InputHTMLAttributes, type ReactNode } from 'react'
import { LoaderCircle, type LucideIcon } from 'lucide-react'
import { cn } from '@/lib/cn'

// ---------------------------------------------------------------- Button

type Variant = 'primary' | 'secondary' | 'ghost' | 'subtle' | 'danger' | 'outline'
type Size = 'xs' | 'sm' | 'md' | 'lg'

const variants: Record<Variant, string> = {
  primary:
    'bg-accent-solid text-accent-solid-fg shadow-xs hover:brightness-110 active:brightness-95 [&_svg]:text-accent-solid-fg/90',
  secondary: 'bg-surface-2 text-fg border border-line hover:bg-surface-3 hover:border-line-strong shadow-xs',
  outline: 'border border-line-strong text-fg hover:bg-hover',
  ghost: 'text-muted hover:text-fg hover:bg-hover',
  subtle: 'bg-accent-softer text-accent-text hover:bg-accent-soft',
  danger: 'bg-danger/12 text-danger hover:bg-danger/20',
}
const sizes: Record<Size, string> = {
  xs: 'h-6 px-2 text-xs gap-1 rounded-sm [&_svg]:size-3.5',
  sm: 'h-7 px-2.5 text-sm gap-1.5 rounded-md [&_svg]:size-3.5',
  md: 'h-8 px-3 text-sm gap-2 rounded-md [&_svg]:size-4',
  lg: 'h-10 px-4 text-base gap-2 rounded-lg [&_svg]:size-4',
}
const iconSizes: Record<Size, string> = {
  xs: 'size-6 rounded-sm [&_svg]:size-3.5',
  sm: 'size-7 rounded-md [&_svg]:size-4',
  md: 'size-8 rounded-md [&_svg]:size-4',
  lg: 'size-10 rounded-lg [&_svg]:size-5',
}

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant
  size?: Size
  icon?: LucideIcon
  iconRight?: LucideIcon
  loading?: boolean
  /** Tooltip text (global tooltip layer). */
  tip?: string
  kbd?: string
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'secondary', size = 'md', icon: Icon, iconRight: IconRight, loading, tip, kbd, className, children, disabled, type = 'button', ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      data-tip={tip}
      data-tip-kbd={kbd}
      disabled={disabled || loading}
      className={cn(
        'inline-flex shrink-0 items-center justify-center font-medium whitespace-nowrap select-none transition-[background-color,color,border-color,filter,box-shadow] duration-150 disabled:pointer-events-none disabled:opacity-45',
        variants[variant],
        sizes[size],
        className,
      )}
      {...rest}
    >
      {loading ? <LoaderCircle className="animate-spin" /> : Icon ? <Icon /> : null}
      {children}
      {IconRight && <IconRight className="opacity-70" />}
    </button>
  )
})

export interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  icon: LucideIcon
  label: string
  size?: Size
  variant?: Variant
  active?: boolean
  kbd?: string
  tipSide?: 'top' | 'bottom' | 'left' | 'right'
}

export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { icon: Icon, label, size = 'md', variant = 'ghost', active, kbd, tipSide, className, type = 'button', ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      aria-label={label}
      data-tip={label}
      data-tip-kbd={kbd}
      data-tip-side={tipSide}
      className={cn(
        'inline-flex shrink-0 items-center justify-center transition-colors duration-150 disabled:pointer-events-none disabled:opacity-40',
        variants[variant],
        iconSizes[size],
        active && 'bg-active text-fg',
        className,
      )}
      {...rest}
    >
      <Icon />
    </button>
  )
})

// ---------------------------------------------------------------- Input

export interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  icon?: LucideIcon
  right?: ReactNode
  wrapClassName?: string
}

export const Input = forwardRef<HTMLInputElement, InputProps>(function Input(
  { icon: Icon, right, className, wrapClassName, ...rest },
  ref,
) {
  return (
    <div
      className={cn(
        'group/input flex h-8 items-center gap-2 rounded-md border border-line bg-surface px-2.5 transition-[border-color,box-shadow] duration-150 focus-within:border-accent-line focus-within:shadow-[0_0_0_3px_var(--accent-softer)]',
        wrapClassName,
      )}
    >
      {Icon && <Icon className="size-4 shrink-0 text-subtle" />}
      <input
        ref={ref}
        spellCheck={false}
        autoComplete="off"
        className={cn('h-full min-w-0 flex-1 bg-transparent text-sm text-fg outline-none placeholder:text-subtle', className)}
        {...rest}
      />
      {right}
    </div>
  )
})

// ---------------------------------------------------------------- small bits

export function Kbd({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <kbd
      className={cn(
        'inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-xs border border-line bg-surface-2 px-1 font-sans text-2xs font-medium text-subtle shadow-[0_1px_0_var(--border)]',
        className,
      )}
    >
      {children}
    </kbd>
  )
}

export function Spinner({ className }: { className?: string }) {
  return <LoaderCircle className={cn('size-4 animate-spin text-subtle', className)} />
}

export function Skeleton({ className, style }: { className?: string; style?: CSSProperties }) {
  return <div className={cn('skeleton', className)} style={style} />
}

export function Dot({ color, className }: { color: string; className?: string }) {
  return <span className={cn('inline-block size-2 shrink-0 rounded-full', className)} style={{ background: color }} />
}

export function Badge({ children, tone = 'neutral', className, icon: Icon }: { children: ReactNode; tone?: 'neutral' | 'accent' | 'warning' | 'danger' | 'success'; className?: string; icon?: LucideIcon }) {
  const tones = {
    neutral: 'bg-surface-3 text-muted',
    accent: 'bg-accent-soft text-accent-text',
    warning: 'bg-warning/15 text-warning',
    danger: 'bg-danger/15 text-danger',
    success: 'bg-success/15 text-success',
  }
  return (
    <span className={cn('inline-flex h-5 items-center gap-1 rounded-sm px-1.5 text-2xs font-medium whitespace-nowrap', tones[tone], className)}>
      {Icon && <Icon className="size-3" />}
      {children}
    </span>
  )
}

export function ProgressBar({ value, indeterminate, className, color }: { value?: number; indeterminate?: boolean; className?: string; color?: string }) {
  return (
    <div className={cn('relative h-1.5 overflow-hidden rounded-full bg-surface-3', className)}>
      {indeterminate ? (
        <div className="progress-indeterminate absolute inset-y-0 w-2/5 rounded-full" style={{ background: color ?? 'var(--accent)' }} />
      ) : (
        <div
          className="h-full rounded-full transition-[width] duration-500 ease-out"
          style={{ width: `${Math.max(0, Math.min(100, value ?? 0))}%`, background: color ?? 'var(--accent)' }}
        />
      )}
    </div>
  )
}

export function Switch({ checked, onChange, disabled, label }: { checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; label?: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        'relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border border-transparent transition-colors duration-200 disabled:opacity-50',
        checked ? 'bg-accent' : 'bg-surface-3 border-line',
      )}
    >
      <span
        className={cn(
          'inline-block size-4 rounded-full bg-white shadow-sm transition-transform duration-200 ease-out-soft',
          checked ? 'translate-x-[17px]' : 'translate-x-[1px]',
        )}
      />
    </button>
  )
}

export function Segmented<T extends string>({
  value, onChange, options, size = 'sm', className,
}: {
  value: T
  onChange: (v: T) => void
  options: { value: T; label?: string; icon?: LucideIcon; tip?: string }[]
  size?: 'xs' | 'sm'
  className?: string
}) {
  return (
    <div role="radiogroup" className={cn('inline-flex items-center gap-0.5 rounded-md bg-surface-2 p-0.5 border border-line', className)}>
      {options.map((o) => {
        const active = o.value === value
        const Icon = o.icon
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={active}
            aria-label={o.label ?? o.tip}
            data-tip={o.tip}
            onClick={() => onChange(o.value)}
            className={cn(
              'inline-flex items-center justify-center gap-1.5 rounded-sm font-medium transition-all duration-150',
              size === 'xs' ? 'h-5 px-1.5 text-2xs [&_svg]:size-3' : 'h-6 px-2 text-xs [&_svg]:size-3.5',
              active ? 'bg-surface text-fg shadow-sm' : 'text-subtle hover:text-fg',
            )}
          >
            {Icon && <Icon />}
            {o.label}
          </button>
        )
      })}
    </div>
  )
}

export function EmptyState({
  icon: Icon, title, children, action, className,
}: {
  icon: LucideIcon
  title: string
  children?: ReactNode
  action?: ReactNode
  className?: string
}) {
  return (
    <div className={cn('flex flex-col items-center justify-center px-6 py-16 text-center animate-fade-in', className)}>
      <div className="relative mb-5">
        <div className="absolute inset-0 -m-3 rounded-full bg-accent-softer blur-xl" />
        <div className="relative flex size-14 items-center justify-center rounded-2xl border border-line bg-surface shadow-md">
          <Icon className="size-6 text-accent-text" />
        </div>
      </div>
      <h3 className="text-md font-semibold text-fg">{title}</h3>
      {children && <div className="mt-1.5 max-w-sm text-sm text-muted">{children}</div>}
      {action && <div className="mt-5 flex items-center gap-2">{action}</div>}
    </div>
  )
}

export function Card({ children, className, ...rest }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div className={cn('rounded-xl border border-line bg-surface shadow-xs', className)} {...rest}>
      {children}
    </div>
  )
}

export function SectionTitle({ children, right, className }: { children: ReactNode; right?: ReactNode; className?: string }) {
  return (
    <div className={cn('mb-3 flex items-center justify-between gap-3', className)}>
      <h2 className="text-xs font-semibold tracking-wide text-subtle uppercase">{children}</h2>
      {right}
    </div>
  )
}

export function Checkbox({ checked, indeterminate, className }: { checked: boolean; indeterminate?: boolean; className?: string }) {
  return (
    <span
      aria-hidden
      className={cn(
        'inline-flex size-4 shrink-0 items-center justify-center rounded-[5px] border transition-colors duration-150',
        checked || indeterminate ? 'border-accent bg-accent text-accent-fg' : 'border-line-strong bg-surface',
        className,
      )}
    >
      {checked ? (
        <svg viewBox="0 0 16 16" className="size-3" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
          <path d="M3.5 8.5l3 3 6-7" />
        </svg>
      ) : indeterminate ? (
        <span className="h-0.5 w-2 rounded bg-current" />
      ) : null}
    </span>
  )
}
