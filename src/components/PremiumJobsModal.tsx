import React from 'react';
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Sparkles, X } from 'lucide-react';

interface PremiumJobsModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
  tokenEstimate?: number;
}

export function PremiumJobsModal({ open, onOpenChange, onConfirm, tokenEstimate }: PremiumJobsModalProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md border-amber-500/30">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-amber-500">
            <Sparkles className="w-5 h-5" />
            Premium Override Active
          </DialogTitle>
          <DialogDescription className="pt-2">
            You are about to run this batch using <strong>Premium Vertex AI</strong>.
            This will consume your GCP credits.
            {tokenEstimate && (
              <span className="block mt-2 text-xs text-muted-foreground">
                Estimated consumption: ~{tokenEstimate.toLocaleString()} tokens
              </span>
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter className="mt-4 gap-2 sm:gap-0">
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            <X className="w-4 h-4 mr-2" /> Cancel
          </Button>
          <Button 
            className="bg-amber-500 hover:bg-amber-600 text-white"
            onClick={() => {
              onConfirm();
              onOpenChange(false);
            }}
          >
            <Sparkles className="w-4 h-4 mr-2" /> Proceed
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
