"use client";

import { useState } from "react";
import { Button, Card, Dialog, Switch, useSnackbar } from "@/components/ui";
import { fetchGuideTasks, useClearGuideTasks, useGuideMe, useSetGuideConsent } from "@/lib/api/queries";

const FAILED = "That did not work. Try again.";

/** Asked once, above the guide, until the person chooses. Nothing is kept before that. */
export function ConsentCard() {
  const me = useGuideMe();
  const choose = useSetGuideConsent();
  const { show } = useSnackbar();
  if (!me.data?.canSave || me.data.consent) return null;
  const set = (agreed: boolean) => choose.mutate(agreed, { onError: () => show({ message: FAILED }) });
  return (
    <Card>
      <h2 className="type-title-large text-on-surface">May we keep your tasks for our study?</h2>
      <div className="mt-2 space-y-2 type-body-medium text-on-surface-variant">
        <p>This is a final-year project. Your tasks show us whether the guide really helps.</p>
        <ul className="list-disc space-y-1 pl-5">
          <li><strong>What we keep:</strong> what you type here, our question and your answer, the finished prompt, the suggested models, and whether it worked. It is linked to your account.</li>
          <li><strong>Where:</strong> on the project owner&apos;s computer. Only the project team can read it. Our report shows totals, never your words. On the web address, your text passes through Cloudflare on its way.</li>
          <li><strong>How long:</strong> until you delete it or the project ends. You can see it, download it, delete it or stop at any time.</li>
        </ul>
        <p>The guide works the same if you say no. Either way, do not type passwords or anyone&apos;s private details.</p>
      </div>
      <div className="mt-4 flex flex-wrap gap-2">
        <Button variant="outlined" size="lg" disabled={choose.isPending} onClick={() => set(true)}>Yes, keep my tasks</Button>
        <Button variant="outlined" size="lg" disabled={choose.isPending} onClick={() => set(false)}>No, don&apos;t keep them</Button>
      </div>
    </Card>
  );
}

/** See, download, delete or stop. Shown after the choice. */
export function YourData({ onDeleted }: { onDeleted: () => void }) {
  const me = useGuideMe();
  const choose = useSetGuideConsent();
  const clear = useClearGuideTasks();
  const { show } = useSnackbar();
  const [asking, setAsking] = useState(false);
  if (!me.data?.canSave || !me.data.consent) return null;
  const { saved, consent } = me.data;

  const download = async () => {
    try {
      const url = URL.createObjectURL(new Blob([JSON.stringify(await fetchGuideTasks(), null, 2)], { type: "application/json" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = "my-guide-tasks.json";
      link.click();
      URL.revokeObjectURL(url);
    } catch {
      show({ message: FAILED });
    }
  };

  return (
    <Card>
      <h2 className="type-title-medium text-on-surface">Your data</h2>
      <Switch
        checked={consent.agreed}
        onCheckedChange={(agreed) => choose.mutate(agreed, { onError: () => show({ message: FAILED }) })}
        label="Keep my tasks for the study"
        description="Turning this off stops saving. Tasks already saved stay until you delete them."
        disabled={choose.isPending}
      />
      <div className="flex flex-wrap items-center gap-2">
        <p className="mr-auto type-body-medium text-on-surface-variant">{saved === 1 ? "1 task saved." : `${saved} tasks saved.`}</p>
        <Button variant="text" size="lg" disabled={!saved} onClick={() => void download()}>Download</Button>
        <Button variant="text" size="lg" disabled={!saved} onClick={() => setAsking(true)}>Delete</Button>
      </div>
      <Dialog
        open={asking}
        onOpenChange={setAsking}
        title="Delete your saved tasks?"
        description={`This deletes ${saved === 1 ? "1 task" : `${saved} tasks`} from the project owner's computer and from this browser. It cannot be undone.`}
        footer={
          <>
            <Button variant="text" size="lg" onClick={() => setAsking(false)}>Keep them</Button>
            <Button
              size="lg"
              disabled={clear.isPending}
              onClick={() => clear.mutate(undefined, {
                onSuccess: () => { setAsking(false); onDeleted(); show({ message: "Your tasks were deleted" }); },
                onError: () => show({ message: FAILED }),
              })}
            >
              Delete
            </Button>
          </>
        }
      />
    </Card>
  );
}
