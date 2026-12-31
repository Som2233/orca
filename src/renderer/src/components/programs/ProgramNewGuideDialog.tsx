import { MessageSquarePlus, ShieldCheck } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'

export function ProgramNewGuideDialog({
  open,
  onClose,
  onGoToPrimaryChat
}: {
  open: boolean
  onClose: () => void
  onGoToPrimaryChat: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <Dialog open={open} onOpenChange={(next) => (!next ? onClose() : undefined)}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>
            {t('programs.createGuide.title', 'Start a long-term project in main chat')}
          </DialogTitle>
          <DialogDescription>
            {t(
              'programs.createGuide.description',
              'No manual setup forms needed. Tell your main assistant what you want managed long-term—it will draft the rules, resource boundaries, and read-only trial period for your local confirmation.'
            )}
          </DialogDescription>
        </DialogHeader>
        <div className="flex items-start gap-2 rounded-lg border border-border/70 bg-muted/30 px-3 py-2.5 text-xs text-muted-foreground">
          <ShieldCheck
            className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400"
            aria-hidden
          />
          <span>
            {t(
              'programs.createGuide.guardrailHint',
              'Every new project starts in read-only trial mode first, so nothing is changed until you review and switch it to running.'
            )}
          </span>
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" size="sm" onClick={onClose}>
            {t('common.cancel', 'Cancel')}
          </Button>
          <Button type="button" size="sm" onClick={onGoToPrimaryChat}>
            <MessageSquarePlus className="mr-1.5 size-3.5" aria-hidden />
            {t('programs.createGuide.goToChat', 'Open main chat to create')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
