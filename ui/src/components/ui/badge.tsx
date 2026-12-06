import { cva, type VariantProps } from 'class-variance-authority';
import * as React from 'react';
import { cn } from '@/lib/utils';

const badgeVariants = cva(
  'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium whitespace-nowrap',
  {
    variants: {
      tone: {
        neutral: 'border-border text-muted-foreground',
        active: 'border-amber-400/30 bg-amber-400/10 text-amber-300',
        success: 'border-emerald-400/30 bg-emerald-400/10 text-emerald-300',
        danger: 'border-red-400/30 bg-red-400/10 text-red-300',
        trial: 'border-violet-400/40 bg-violet-400/10 text-violet-300',
      },
    },
    defaultVariants: { tone: 'neutral' },
  },
);

export function Badge({
  className,
  tone,
  ...props
}: React.ComponentProps<'span'> & VariantProps<typeof badgeVariants>) {
  return <span className={cn(badgeVariants({ tone }), className)} {...props} />;
}
