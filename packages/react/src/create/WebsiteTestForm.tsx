import { useState } from "react";
import { Button, Field, Input, Select, Snippet } from "../ui.js";
import type { CreatedTest, CreateTestProps } from "../types.js";
import {
  AudienceCard,
  BasicsCard,
  finishTest,
  InstallStep,
  SlotCards,
  useBasics,
  useSlots,
  variantName
} from "./shared.js";

/**
 * Website test: on-page content served by the SDK. Each element (slot)
 * carries text variants; with several elements one model optimizes the
 * COMBINATION, which two separate tests cannot see. The install step
 * hands over the tag and a createTest call carrying the ENCODED config,
 * so the page serves exactly the test that was created here, identity
 * and stats key included.
 */

interface TextVariant {
  name: string;
  text: string;
}

function fresh(index: number): TextVariant {
  return { name: variantName(index), text: "" };
}

/** What the tag counts when told nothing (DEFAULT_REWARD_EVENTS, sdk). */
const DEFAULT_REWARD_EVENTS = [
  "purchase",
  "sign_up",
  "generate_lead",
  "conversion"
];

/** For pages without GA4: goes on the page that means "converted". */
const CONVERSION_CALL =
  `<script>\n` +
  `  window.addEventListener("load", function () {\n` +
  `    if (window.livevariant) window.livevariant.sdk.trackConversion();\n` +
  `  });\n` +
  `</script>`;

/** The names typed into the form, or undefined for the defaults. */
function parseEvents(input: string): string[] | undefined {
  const names = input
    .split(",")
    .map(name => name.trim())
    .filter(Boolean);
  return names.length > 0 ? names : undefined;
}

function escapeAttribute(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
}

export function WebsiteTestForm(props: CreateTestProps) {
  const basics = useBasics(props);
  const elements = useSlots<TextVariant>(fresh, "headline");
  const [rewardEvents, setRewardEvents] = useState("");
  const keys = props.publishableKeys ?? [];
  const [pk, setPk] = useState<string | null>(null);
  const activeKey = pk ?? keys[0];
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState<CreatedTest | null>(null);

  async function create() {
    setBusy(true);
    setError(null);
    try {
      const test = await finishTest({
        type: "website",
        basics,
        slots: Object.fromEntries(
          elements.slots.map(slot => [
            slot.key.trim(),
            slot.variants.map(v => ({ name: v.name, text: v.text }))
          ])
        ),
        rewardEvents: parseEvents(rewardEvents)
      });
      props.onCreated(test);
      setCreated(test);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  if (created) {
    const applyLines = elements.slots
      .map(slot => {
        // Keys like "element-2" are not identifiers: dot access would
        // parse as subtraction in the pasted snippet.
        const access = /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(slot.key)
          ? `test.slots.${slot.key}.text`
          : `test.slots["${slot.key}"].text`;
        return `document.querySelector("#${slot.key}").textContent =\n  ${access};`;
      })
      .join("\n");
    const events = parseEvents(rewardEvents);
    // Only a real key goes in the tag: there is nothing to register to
    // without one. The reward events are repeated here because the tag
    // runs the page's one GA watcher and starts before the test loads.
    const attributes = [
      `src="${created.serverUrl}/sdk.js"`,
      ...(activeKey ? [`data-publishable-key="${activeKey}"`] : []),
      ...(events
        ? [`data-reward-events="${escapeAttribute(events.join(","))}"`]
        : [])
    ];
    const ids = elements.slots.map(slot => `id="${slot.key}"`).join(", ");
    return (
      <InstallStep
        title="Install it on your site"
        onDone={props.onDone && (() => props.onDone?.(created))}
      >
        {keys.length > 1 && (
          <Field
            label="Publishable key for the snippets"
            htmlFor="lv-pk"
            hint="Any key of the organization that should own this test's registration."
          >
            <Select
              id="lv-pk"
              value={activeKey}
              onChange={e => setPk(e.target.value)}
            >
              {keys.map(key => (
                <option key={key} value={key}>
                  {key}
                </option>
              ))}
            </Select>
          </Field>
        )}
        <Snippet
          intro="The tag, once, directly in the page's <head>. Not through Google Tag Manager: it would arrive after the next snippet has run, and the test would not start."
          code={`<script defer ${attributes.join("\n        ")}></script>`}
        />
        <Snippet
          intro={`Then this at the end of <body>, on the page being tested. The element it fills needs a matching id (${ids}). The encoded string IS this exact test (identity, region and stats key included):`}
          code={`<script type="module">\nconst test = await window.livevariant.sdk.createTest(\n  "${created.encoded}"\n);\n${applyLines}\n</script>`}
        />
        <Snippet
          intro={`Conversions: these Google Analytics events count on their own, on any page with the tag: ${(events ?? DEFAULT_REWARD_EVENTS).join(", ")}. If the site sends none of them, put this on the page that counts as a conversion (a thank-you page, for example), next to the tag:`}
          code={CONVERSION_CALL}
        />
        <p className="lv-hint">
          Both ways count for every LiveVariant test the visitor is in, not only
          this one.
          {events &&
            " The event names on the tag replace the defaults for all of them: if other tests on this site count different events, list those there too."}
        </p>
        <Snippet
          intro="Prefer a bundler? Same call via npm (npm i @livevariant/sdk); with the tag on the page no options are needed:"
          code={`import { createTest } from "@livevariant/sdk";\n\nconst test = await createTest("${created.encoded}");\n${applyLines}`}
        />
        {keys.length === 0 && (
          <p className="lv-hint">
            To have this test appear under My tests automatically, verify your
            domain in Settings and add data-publishable-key with a key from
            there to the tag. The test runs without it.
          </p>
        )}
      </InstallStep>
    );
  }

  return (
    <div className="lv-root">
      <BasicsCard basics={basics} namePlaceholder="Homepage hero headline" />
      <SlotCards
        state={elements}
        description="The text alternatives this element cycles through while the model learns."
        renderVariant={(variant, slotIndex, i) => (
          <Input
            placeholder="Ship faster with adaptive testing"
            aria-label={`Element ${slotIndex + 1} variant ${i + 1} text`}
            value={variant.text}
            onChange={e =>
              elements.patchVariant(slotIndex, i, { text: e.target.value })
            }
          />
        )}
      />
      <AudienceCard basics={basics}>
        <Field
          label="Reward events (GA4, comma-separated)"
          htmlFor="lv-rewards"
          hint="Conversions counted from your existing analytics events; sensible defaults if empty."
        >
          <Input
            id="lv-rewards"
            placeholder="purchase, sign_up"
            value={rewardEvents}
            onChange={e => setRewardEvents(e.target.value)}
          />
        </Field>
      </AudienceCard>
      {error && (
        <p className="lv-error" role="alert">
          {error}
        </p>
      )}
      <div>
        <Button size="lg" disabled={busy} onClick={() => void create()}>
          Create website test
        </Button>
      </div>
    </div>
  );
}
