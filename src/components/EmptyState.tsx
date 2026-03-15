import React from 'react';
import { LucideIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';

interface EmptyStateProps {
  icon: LucideIcon;
  title: string;
  subtitle: string;
  actionLabel?: string;
  onAction?: () => void;
  secondaryLabel?: string;
  onSecondary?: () => void;
}

export function EmptyState({
  icon: Icon,
  title,
  subtitle,
  actionLabel,
  onAction,
  secondaryLabel,
  onSecondary,
}: EmptyStateProps) {
  return (
    <div className="flex items-center justify-center h-full">
      <Card className="max-w-sm w-full border-dashed">
        <CardContent className="flex flex-col items-center text-center pt-10 pb-8 px-8 space-y-4">
          <div className="w-12 h-12 rounded-full bg-muted flex items-center justify-center">
            <Icon className="w-6 h-6 text-muted-foreground" />
          </div>
          <div className="space-y-1.5">
            <h3 className="text-sm font-semibold">{title}</h3>
            <p className="text-xs text-muted-foreground leading-relaxed">{subtitle}</p>
          </div>
          {actionLabel && onAction && (
            <Button size="sm" onClick={onAction} className="mt-2">
              {actionLabel}
            </Button>
          )}
          {secondaryLabel && onSecondary && (
            <button
              onClick={onSecondary}
              className="text-xs text-muted-foreground hover:text-foreground underline underline-offset-2 transition-colors"
            >
              {secondaryLabel}
            </button>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
