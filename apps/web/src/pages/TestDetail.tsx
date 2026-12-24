import { useCallback, useEffect, useState } from "react";
import { Link, useParams } from "react-router";
import { Bookmark, Check, Copy, UserPlus } from "lucide-react";
import {
  buildTestUrls,
  clickTarget,
  configToTemplateQuery,
  slotEntries
} from "@livevariant/core";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle
} from "@/components/ui/card";
import { NativeSelect } from "@/components/ui/select";
import { StatsPanel } from "@/components/StatsPanel";
import {
  claimAndRegister,
  fetchTestStatus,
  setActiveOrg,
  useAccount,
  type TestStatus
} from "@/lib/account";
import { useResolvedTest, type ResolvedTest } from "@/lib/resolve-test";
import type { Variant } from "@livevariant/core";

/** Attribute-position escaping for URLs embedded into a srcdoc. */
function escapeAttr(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/**
 * Variant content is an UNTRUSTED source: this page renders configs
 * that arrive in anyone's manage URL. Everything remotely active
 * (images from arbitrary hosts, author-supplied HTML) therefore renders
 * inside a fully sandboxed iframe: `sandbox=""` runs no script and
 * gives the document an opaque origin, so nothing in it can reach our
 * JS, cookies or storage. The meta referrer keeps this dashboard's URL
 * out of foreign image servers' logs.
 */
function SandboxPreview({ body, title }: { body: string; title: string }) {
  const doc =
    `<!doctype html><meta charset="utf-8">` +
    `<meta name="referrer" content="no-referrer">` +
    `<style>html,body{margin:0;padding:4px;background:transparent;` +
    `font:12px system-ui}img{max-width:100%;max-height:150px;display:block;` +
    `margin:0 auto}</style>` +
    body;
  return (
    <iframe
      sandbox=""
      srcDoc={doc}
      title={title}
      referrerPolicy="no-referrer"
      loading="lazy"
      className="h-40 w-full rounded border-0 bg-white"
    />
  );
}

/** Our own protected asset URLs: /a/<sha256> paths that 403 unsigned. */
function isProtectedAssetUrl(url: string): boolean {
  try {
    return /^\/a\/[0-9a-f]{64}$/.test(new URL(url).pathname);
  } catch {
    return false;
  }
}

/**
 * One variant, previewed by what it IS: images render as themselves
 * (protected assets through a signed preview URL when the page holds
 * the secret), destinations as links, text as text, HTML rendered but
 * sandboxed. Markdown stays source: rendering it would mean an HTML
 * conversion of untrusted input for cosmetic gain.
 */
function VariantTile({
  variant,
  index,
  signedAssets
}: {
  variant: Variant;
  index: number;
  signedAssets: Record<string, string>;
}) {
  const name = variant.name ?? `v${index + 1}`;
  const image = variant.image
    ? (signedAssets[variant.image] ?? variant.image)
    : undefined;
  const imageLocked =
    variant.image !== undefined &&
    signedAssets[variant.image!] === undefined &&
    isProtectedAssetUrl(variant.image!);
  const text = variant.md ?? variant.text;
  return (
    <div className="space-y-2 rounded-lg border p-3">
      <div className="flex items-baseline gap-2">
        <span className="text-sm font-medium">{name}</span>
        {index === 0 && (
          <span className="text-muted-foreground text-xs">control</span>
        )}
      </div>
      {image &&
        (imageLocked ? (
          <p className="text-muted-foreground text-xs">
            Protected image asset; open this page with the manage link (its
            #fragment holds the secret) to preview it:{" "}
            <span className="font-mono break-all">{variant.image}</span>
          </p>
        ) : (
          <SandboxPreview
            body={`<img src="${escapeAttr(image)}" alt="">`}
            title={`Variant ${name} image`}
          />
        ))}
      {variant.url && (
        <p className="text-sm break-all">
          Destination:{" "}
          <a
            href={variant.url}
            target="_blank"
            rel="noopener noreferrer"
            className="underline"
          >
            {variant.url}
          </a>
        </p>
      )}
      {variant.html !== undefined && (
        <SandboxPreview body={variant.html} title={`Variant ${name} HTML`} />
      )}
      {text !== undefined && (
        <pre className="bg-muted max-h-32 overflow-auto rounded p-2 text-xs whitespace-pre-wrap">
          {text.length > 400 ? `${text.slice(0, 400)}…` : text}
        </pre>
      )}
      {variant.redirectUrl && (
        <p className="text-muted-foreground text-xs break-all">
          Click lands on {variant.redirectUrl}
        </p>
      )}
    </div>
  );
}

/**
 * Every slot's variants at a glance, previewed by type. The reader is
 * whoever holds a manage link, often not the person who built the test,
 * so this answers "what is actually being tested?" without tooling.
 */
function VariantsCard({ test }: { test: ResolvedTest }) {
  const slots = Object.entries(test.config?.slots ?? {});
  const [signedAssets, setSignedAssets] = useState<Record<string, string>>({});

  // Protected assets 403 without a signature; holding the stats secret
  // entitles this page to short-lived preview URLs (same authority as
  // reading the stats themselves).
  const wantsSigning =
    test.statsSecret !== null &&
    slots.some(([, variants]) =>
      variants.some(v => v.image && isProtectedAssetUrl(v.image))
    );
  useEffect(() => {
    if (!wantsSigning) {
      setSignedAssets({});
      return;
    }
    let live = true;
    fetch(`/stats/${test.encoded}/assets`, {
      headers: { authorization: `Bearer ${test.statsSecret}` }
    })
      .then(res => (res.ok ? res.json() : { assets: {} }))
      .then((body: { assets?: Record<string, string> }) => {
        if (live) {
          setSignedAssets(body.assets ?? {});
        }
      })
      .catch(() => {
        // Previews degrade to the locked notice; the page still works.
      });
    return () => {
      live = false;
    };
  }, [test, wantsSigning]);

  if (slots.length === 0) {
    return null;
  }
  return (
    <Card>
      <CardHeader>
        <CardTitle>Variants</CardTitle>
        <CardDescription>
          {slots.length > 1
            ? `${slots.length} elements tested as one combination; the first variant of each is the control.`
            : "The first variant is the control."}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {slots.map(([slot, variants]) => (
          <div key={slot} className="space-y-2">
            {slots.length > 1 && (
              <div className="text-sm font-medium">{slot}</div>
            )}
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {variants.map((variant, i) => (
                <VariantTile
                  key={i}
                  variant={variant}
                  index={i}
                  signedAssets={signedAssets}
                />
              ))}
            </div>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}

function CopyField({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="space-y-1">
      <div className="text-sm font-medium">{label}</div>
      <div className="flex items-center gap-2">
        {/* A read-only input rather than a <code> block: these URLs are
            longer than the column, and truncated text you cannot scroll
            through is text you cannot check. */}
        <input
          readOnly
          value={value}
          aria-label={label}
          onFocus={event => event.currentTarget.select()}
          className="flex-1 rounded bg-muted px-2 py-1.5 font-mono text-xs"
        />
        <Button
          variant="outline"
          size="icon"
          aria-label={`Copy ${label}`}
          onClick={() => {
            navigator.clipboard
              .writeText(value)
              .then(() => {
                setCopied(true);
                setTimeout(() => setCopied(false), 1500);
              })
              .catch(() => {
                // Denied clipboard must not show a green check.
              });
          }}
        >
          {copied ? <Check /> : <Copy />}
        </Button>
      </div>
    </div>
  );
}

/**
 * The "own this test" surface. Renders nothing on deployments without
 * accounts, which is every self-host without the module: the page then
 * IS the account-free product.
 */
function AccountCard({
  test,
  onSaved
}: {
  test: ResolvedTest;
  onSaved: () => void;
}) {
  const account = useAccount();
  const [claiming, setClaiming] = useState(false);
  const [claimed, setClaimed] = useState(false);
  const [status, setStatus] = useState<TestStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [targetOrg, setTargetOrg] = useState<string | null>(null);

  const orgs = account.me?.orgs ?? [];
  const activeOrgId = account.me?.activeOrgId ?? orgs[0]?.id ?? null;
  const chosenOrg = targetOrg ?? activeOrgId;

  // Same staleness rule for the just-claimed flag and org choice: they
  // describe the test they were set for, not whichever comes next.
  // Keyed on the test's IDENTITY: the object is replaced on unrelated
  // updates (saving to the browser), which must not wipe fresh state.
  useEffect(() => {
    setClaimed(false);
    setTargetOrg(null);
  }, [test.testId]);

  // The registry, not component state, knows whether this test is
  // already claimed: without asking, every reload of a claimed test's
  // manage page would re-offer the claim button forever. The reset
  // matters when navigation swaps the test within this mounted route:
  // the previous test's verdict must never describe the next one.
  useEffect(() => {
    setStatus(null);
    if (!test.statsSecret || !account.available) {
      return;
    }
    let live = true;
    fetchTestStatus({ encoded: test.encoded, statsSecret: test.statsSecret })
      .then(current => {
        if (live) {
          setStatus(current);
        }
      })
      .catch(() => {
        // Status is advisory; the card still renders the claim path.
      });
    return () => {
      live = false;
    };
  }, [test.encoded, test.statsSecret, account.available, claimed]);

  // Claiming is EXPLICIT: with several organizations, an automatic
  // claim would silently pick one of them, and a test filed under the
  // wrong org is worse than one extra click.
  const claim = useCallback(() => {
    if (!test.statsSecret) {
      return;
    }
    setClaiming(true);
    setError(null);
    const switchFirst =
      chosenOrg && chosenOrg !== activeOrgId
        ? setActiveOrg(chosenOrg)
        : Promise.resolve();
    switchFirst
      .then(() =>
        claimAndRegister({
          statsSecret: test.statsSecret!,
          encoded: test.encoded,
          name: test.name
        })
      )
      .then(() => {
        setClaimed(true);
        onSaved();
        account.refresh();
      })
      .catch(err => {
        setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => setClaiming(false));
  }, [test, chosenOrg, activeOrgId, onSaved, account]);

  if (!account.ready || !account.available || !test.statsSecret) {
    return null;
  }
  const next = `/manage/${test.encoded}`;
  const chosenName =
    orgs.find(org => org.id === chosenOrg)?.name ?? "my account";
  return (
    <Card>
      <CardHeader>
        <CardTitle>Account</CardTitle>
        <CardDescription>
          A claimed test follows you across browsers, and nobody else can claim
          it. Your stats secret keeps working either way.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {account.me ? (
          status?.claimed && status.org && !claimed ? (
            <p className="text-sm">
              <Check className="mr-1 inline size-4" />{" "}
              {status.org.mine ? (
                <>
                  In your account ({status.org.name}). Find it under{" "}
                  <Link to="/tests">My tests</Link>.
                </>
              ) : (
                <>Already claimed by {status.org.name}.</>
              )}
            </p>
          ) : claimed ? (
            <p className="text-sm">
              <Check className="mr-1 inline size-4" /> Saved to {chosenName}.
              Find it under <Link to="/tests">My tests</Link>.
            </p>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              {orgs.length > 1 && (
                <NativeSelect
                  value={chosenOrg ?? undefined}
                  aria-label="Organization to add this test to"
                  className="h-9 w-auto max-w-48"
                  onChange={event => setTargetOrg(event.target.value)}
                >
                  {orgs.map(org => (
                    <option key={org.id} value={org.id}>
                      {org.name}
                    </option>
                  ))}
                </NativeSelect>
              )}
              <Button disabled={claiming} onClick={claim}>
                <UserPlus />{" "}
                {orgs.length > 1 ? `Add to ${chosenName}` : "Add to my account"}
              </Button>
            </div>
          )
        ) : (
          <Button asChild>
            <Link
              to={`/login?next=${encodeURIComponent(next)}`}
              onClick={onSaved}
            >
              <UserPlus /> Log in or create an account to save your tests
            </Link>
          </Button>
        )}
        {error && <p className="text-destructive text-sm">{error}</p>}
      </CardContent>
    </Card>
  );
}

export function TestDetail() {
  const params = useParams<{ testId?: string; encoded?: string }>();
  const { test, ready, save } = useResolvedTest(params);
  const [snippetCopied, setSnippetCopied] = useState(false);

  if (!ready) {
    return null;
  }
  if (!test) {
    return (
      <div className="space-y-4 text-center">
        <p className="text-muted-foreground">
          {params.encoded
            ? "That link does not contain a valid test."
            : "This test isn't saved in this browser."}
        </p>
        <Button variant="outline" asChild>
          <Link to="/tests">Back to my tests</Link>
        </Button>
      </div>
    );
  }

  const urls = buildTestUrls(
    test.serveUrl,
    test.encoded,
    test.statsSecret ?? undefined,
    window.location.origin
  );
  const multiSlot = test.slots.length > 1;
  const slotParam = (slot: string | null) => (slot ? `slot=${slot}&` : "");
  const entries = test.config ? slotEntries(test.config) : [];
  // Page variants (a url, no image) can also be shared as a plain link:
  // with no id on it, each browser is its own visitor.
  const shareable =
    entries.length > 0 &&
    entries.every(([, variants]) => variants.every(v => v.url && !v.image));
  // The click endpoint refuses unless every variant of the slot has a
  // destination, so a link that would answer 400 is not offered.
  const clickable = (slot: string | null) =>
    !test.config ||
    entries
      .filter(([key]) => slot === null || key === slot)
      .every(([key, variants]) =>
        variants.every(v => clickTarget(test.config!, key, v) !== undefined)
      );
  // The ESP template is derived from the REAL config, so slots, names,
  // dims and the stats key all survive into future campaigns; null when
  // the config has inline content the parameter form cannot express.
  const templateQuery = test.config ? configToTemplateQuery(test.config) : null;
  // Full encoded config: the snippet must be copy-paste runnable.
  const snippet = `import { createTest } from "@livevariant/sdk";

const test = await createTest(
  "${test.encoded}",
  { serverUrl: "${test.serveUrl}" }
);
element.textContent = test.variant.text;`;

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-3">
        <h1 className="font-display text-3xl">{test.name}</h1>
        <div className="ml-auto flex items-center gap-2">
          {!test.saved && test.statsSecret && (
            <Button variant="outline" size="sm" onClick={save}>
              <Bookmark /> Save in this browser
            </Button>
          )}
        </div>
      </div>

      <StatsPanel
        encoded={test.encoded}
        statsSecret={test.statsSecret}
        hasSecret={test.statsSecret !== null}
      />

      <VariantsCard test={test} />

      <AccountCard test={test} onSaved={save} />

      <Card>
        <CardHeader>
          <CardTitle>URLs</CardTitle>
          <CardDescription>
            Serve goes in your email or link; the pixel goes on the thank-you
            page. The manage URL contains your stats secret in its #fragment:
            share it only with people who may see results.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {multiSlot && (
            <p className="text-muted-foreground text-sm">
              This test serves {test.slots.length} elements, so every serve and
              click link says which one it renders via <code>slot</code>; a link
              without one returns an error. Each recipient still gets one sticky
              combination across all of them.
            </p>
          )}
          {shareable &&
            (multiSlot ? test.slots : [null]).map(slot => (
              <CopyField
                key={slot ?? "single"}
                label={slot ? `Share link (${slot})` : "Share link"}
                value={slot ? `${urls.serve}?slot=${slot}` : urls.serve}
              />
            ))}
          <p className="text-muted-foreground text-sm">
            {shareable &&
              "Use the share link anywhere everyone gets the same link: a post, a bio, a QR code. "}
            The links below are for email. Replace{" "}
            <code>{"{{recipient_id}}"}</code> with your email tool's merge tag:
            left as it is, everyone counts as one visitor and sees one variant.
          </p>
          {(multiSlot ? test.slots : [null]).map(slot => (
            <div key={slot ?? "single"} className="space-y-3">
              <CopyField
                label={slot ? `Serve (${slot})` : "Serve"}
                value={`${urls.serve}?${slotParam(slot)}id={{recipient_id}}`}
              />
              {clickable(slot) && (
                <CopyField
                  label={slot ? `Click (${slot})` : "Click"}
                  value={`${urls.click}?${slotParam(slot)}id={{recipient_id}}`}
                />
              )}
            </div>
          ))}
          <CopyField
            label="Pixel"
            value={`${urls.pixel}?id={{recipient_id}}`}
          />
          {test.statsSecret && (
            <CopyField label="Manage (keep private)" value={urls.manage} />
          )}
          <p className="text-muted-foreground pt-1 text-sm">
            If your email carries a tracking image, use the pair below instead.
            The image is fetched by the mail provider, not the reader, and
            whichever request arrives first fixes that recipient's bucket for
            good, so any country the server derives from it belongs to a
            datacenter. These links say so outright rather than leaving it to a
            guess. Context you merge in yourself, like{" "}
            <code>&amp;c_country=nl</code>, still counts.
          </p>
          {(multiSlot ? test.slots : [null]).map(slot => (
            <div key={slot ?? "single"} className="space-y-3">
              <CopyField
                label={
                  slot
                    ? `Serve (${slot}, no derived context)`
                    : "Serve (no derived context)"
                }
                value={`${urls.noAuto.serve}&${slotParam(slot)}id={{recipient_id}}`}
              />
              {clickable(slot) && (
                <CopyField
                  label={
                    slot
                      ? `Click (${slot}, no derived context)`
                      : "Click (no derived context)"
                  }
                  value={`${urls.noAuto.click}&${slotParam(slot)}id={{recipient_id}}`}
                />
              )}
            </div>
          ))}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>ESP template</CardTitle>
          <CardDescription>
            The same test written in plain query parameters instead of an
            encoded config, for building a reusable template in your email
            platform. Wire this in once; campaign managers then fill only the
            variant fields through your ordinary template editor and never touch
            this service. Because the variant URLs are part of a test's
            identity, every campaign becomes its own test automatically, and
            this one stats secret opens all of them.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {templateQuery ? (
            <>
              {(multiSlot ? test.slots : [null]).map(slot => (
                <CopyField
                  key={slot ?? "single"}
                  label={slot ? `Image src (${slot})` : "Image src (serve)"}
                  value={
                    `${test.serveUrl}/s?${templateQuery}` +
                    `&auto=0&id={{recipient_id}}` +
                    (slot ? `&slot=${slot}` : "")
                  }
                />
              ))}
              <CopyField
                label="Link href (click)"
                value={`${test.serveUrl}/c?${templateQuery}&auto=0&id={{recipient_id}}`}
              />
              <p className="text-muted-foreground text-sm">
                Every link carries the identical config string; only the
                trailing <code>slot=</code> differs, saying which element an
                image renders (the click link needs none). Fill the{" "}
                <code>{"{{…}}"}</code> fields through your ESP's template
                editor: the variant image URLs, the landing page, and the
                recipient merge tag. Swapping the variant URLs next campaign
                automatically makes it a fresh test, while the shared{" "}
                <code>kh</code> keeps every campaign readable with this one
                stats secret. <code>ctx</code> dimensions and variant names ride
                along, so segments and labels stay consistent across campaigns.
              </p>
            </>
          ) : (
            <p className="text-muted-foreground text-sm">
              This test has inline content or per-variant click destinations,
              which the parameter form cannot express; use the encoded links
              above instead.
            </p>
          )}
          <p className="text-muted-foreground text-sm">
            <code>kh</code> is the <em>hash</em> of your stats secret, not the
            secret itself. It is already public in every serve URL, so it is
            safe in a link that reaches every recipient; the secret stays in the
            manage link above.
          </p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex-row items-center space-y-0">
          <CardTitle className="flex-1">SDK snippet</CardTitle>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              navigator.clipboard
                .writeText(snippet)
                .then(() => {
                  setSnippetCopied(true);
                  setTimeout(() => setSnippetCopied(false), 1500);
                })
                .catch(() => {
                  // Denied clipboard must not show a green check.
                });
            }}
          >
            {snippetCopied ? <Check /> : <Copy />} Copy
          </Button>
        </CardHeader>
        <CardContent>
          <pre className="overflow-x-auto rounded bg-muted p-3 text-xs">
            <code>{snippet}</code>
          </pre>
        </CardContent>
      </Card>
    </div>
  );
}
