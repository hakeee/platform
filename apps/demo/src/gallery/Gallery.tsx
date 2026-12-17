/**
 * Every @hakeee/ui component: what it's for, its variants, and the code. The
 * examples are live: click, type and open them.
 */
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
  BlockEditor,
  Checkbox,
  ChoiceTile,
  DataTable,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Popover,
  PopoverContent,
  PopoverTrigger,
  type DataColumn,
  type EditorBlock,
  Combobox,
  CopyField,
  DateRangePicker,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  EmbedFrame,
  EmptyState,
  Field,
  formatDate,
  formatHours,
  formatMoney,
  Input,
  Label,
  LogView,
  TraceWaterfall,
  type WaterfallSpan,
  TimeSeriesChart,
  Sparkline,
  ServiceMap,
  MonthGrid,
  NumberInput,
  SavedBadge,
  SegmentedControl,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
  StatTile,
  StatusBadge,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Textarea,
  ThemeToggle,
  addDays,
  startOfWeek,
  todayIso,
  useConfirm,
  useSavedFlash,
  type ComboboxOption,
  type DateRange,
  type LogLine,
  type WeekGridEvent,
  WeekGrid,
  FilterChips,
  PALETTES,
  PaletteSelect,
  SWATCHES,
  SWATCH_FOREGROUND,
  SwatchLegend,
  SwatchPicker,
  swatchVar,
  VirtualList,
  autoSwatch,
  downloadBlob,
  matchesSearch,
  type SwatchColor,
  AgendaList,
  AvailabilityGrid,
  FormFields,
  FormFieldsEditor,
  useToast,
  type FormFieldSpec,
  type FormValues,
  DateNavigator,
  HATCH,
  Timeline,
  TimelineLegendItem,
  stripes,
  type TimelineRow,
} from "@hakeee/ui";
import { CalendarDays, Dog, ExternalLink, Inbox, Mail, MapPin, Pencil, Plus, Trash2, Users } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import { Code } from "../Code.js";

// --- layout ---------------------------------------------------------------------------

const SECTIONS = [
  ["theme", "Palettes, PaletteSelect, ThemeToggle"],
  ["buttons", "Button"],
  ["badges", "Badge and StatusBadge"],
  ["alerts", "Alert"],
  ["cards", "Card, StatTile, EmptyState"],
  ["forms", "Input, Textarea, Field, Label"],
  ["number", "NumberInput"],
  ["formfields", "FormFields, FormFieldsEditor (forms as data)"],
  ["toast", "Toast, useToast"],
  ["choices", "Checkbox, Select, SegmentedControl, ChoiceTile"],
  ["combobox", "Combobox"],
  ["dates", "DateRangePicker, MonthGrid"],
  ["week", "WeekGrid"],
  ["schedule", "DateNavigator, AgendaList (a week on phones)"],
  ["timeline", "Timeline"],
  ["availability", "AvailabilityGrid"],
  ["tabs", "Tabs"],
  ["overlays", "Dialog, Sheet, Popover, DropdownMenu, useConfirm"],
  ["saved", "SavedBadge, CopyField"],
  ["table", "Table"],
  ["datatable", "DataTable (5000 rows)"],
  ["blocks", "BlockEditor"],
  ["log", "LogView"],
  ["trace", "TraceWaterfall"],
  ["charts", "TimeSeriesChart, Sparkline"],
  ["servicemap", "ServiceMap"],
  ["embed", "EmbedFrame"],
  ["swatches", "Swatch, SwatchPicker, SwatchLegend"],
  ["filterchips", "FilterChips"],
  ["format", "Formatting, search and download helpers"],
  ["virtual", "VirtualList (last: it's long)"],
] as const;

function Section({ id, title, intro, children }: { id: string; title: string; intro: ReactNode; children: ReactNode }) {
  return (
    <section id={id} className="scroll-mt-20 space-y-4 border-t pt-8">
      <header className="space-y-1">
        <h2 className="text-xl font-semibold">{title}</h2>
        <p className="text-sm text-muted-foreground">{intro}</p>
      </header>
      {children}
    </section>
  );
}

function Example({ title, code, children }: { title?: string; code: string; children: ReactNode }) {
  return (
    <div className="space-y-2">
      {title && <h3 className="text-sm font-medium">{title}</h3>}
      <div className="rounded-lg border p-4">{children}</div>
      <Code>{code}</Code>
    </div>
  );
}

// --- page -----------------------------------------------------------------------------

export function GalleryPage() {
  return (
    <main className="space-y-8">
      <header className="space-y-2">
        <h1 className="text-3xl font-semibold">UI components</h1>
        <p className="text-muted-foreground">
          <code className="font-mono">@hakeee/ui</code>: shadcn-style components on Radix and Tailwind, themed with CSS variables (light and dark). An app
          without Tailwind of its own imports <code className="font-mono">@hakeee/ui/style.css</code> once. An app with Tailwind (like this one) builds one
          stylesheet: ui's theme plus <code className="font-mono">@source</code> for ui and the modules (see{" "}
          <code className="font-mono">apps/demo/src/index.css</code>); importing both gives two copies of the utilities, and the later one wins.
        </p>
        <nav className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
          {SECTIONS.map(([id, title]) => (
            <a key={id} href={`#${id}`} className="text-muted-foreground underline-offset-4 hover:text-foreground hover:underline">
              {title}
            </a>
          ))}
        </nav>
      </header>
      <Themes />
      <Buttons />
      <Badges />
      <Alerts />
      <Cards />
      <Forms />
      <Numbers />
      <FormFieldsSection />
      <ToastSection />
      <Choices />
      <ComboboxSection />
      <Dates />
      <Week />
      <Schedule />
      <TimelineSection />
      <Availability />
      <TabsSection />
      <Overlays />
      <Saved />
      <TableSection />
      <DataTableSection />
      <Blocks />
      <Log />
      <Trace />
      <Charts />
      <ServiceMapSection />
      <Embed />
      <Swatches />
      <FilterChipsSection />
      <Formatting />
      <Virtual />
    </main>
  );
}

// --- sections added from HodyPesTracker ---

const TOKENS = ["background", "card", "primary", "secondary", "muted", "accent", "destructive", "success", "warning", "info", "border", "ring"] as const;

function Themes() {
  return (
    <Section
      id="theme"
      title="Palettes, PaletteSelect, ThemeToggle"
      intro="Colour palettes over the same tokens, each in light and dark: Neutral (the default), Fern & Clay, Moss and Ember (palettes.css). Pick one here or in the top bar; it's remembered per browser. Apps can add their own palettes in CSS."
    >
      <Example
        code={`configureTheme({ defaultPalette: "fern-clay" }); // before the first render
<PaletteSelect />            // PALETTES by default; or palettes={[...PALETTES, { id: "mine", label: "Mine" }]}
<ThemeToggle />              // system → light → dark
// CSS for your own: :root[data-palette="mine"] { --primary: …; } :root.dark[data-palette="mine"] { … }`}
      >
        <div className="space-y-4">
          <div className="flex items-center gap-2">
            <PaletteSelect />
            <ThemeToggle />
            <span className="text-sm text-muted-foreground">{PALETTES.length} palettes besides Neutral</span>
          </div>
          <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
            {TOKENS.map((token) => (
              <div key={token} className="space-y-1 text-xs">
                <div className="h-10 rounded-md border" style={{ background: `var(--${token})` }} />
                <span className="font-mono text-muted-foreground">--{token}</span>
              </div>
            ))}
          </div>
          <div className="flex flex-wrap gap-2">
            <Button>Primary</Button>
            <Button variant="secondary">Secondary</Button>
            <Button variant="destructive">Destructive</Button>
            <Badge>Badge</Badge>
            <StatusBadge tone="ok" variant="pill">
              ok
            </StatusBadge>
            <StatusBadge tone="warn" variant="pill">
              warn
            </StatusBadge>
          </div>
        </div>
      </Example>
    </Section>
  );
}

const TEAM = ["Hana", "Jan", "Tereza", "Petr", "Eva"];

function Swatches() {
  const [colors, setColors] = useState<Record<string, SwatchColor>>(() => Object.fromEntries(TEAM.map((name, i) => [name, autoSwatch(i)])));
  const [editing, setEditing] = useState("Tereza");
  const taken: Partial<Record<SwatchColor, string[]>> = {};
  for (const [name, color] of Object.entries(colors)) if (name !== editing) (taken[color] ??= []).push(name);
  const monday = startOfWeek(todayIso());
  return (
    <Section
      id="swatches"
      title="Swatch, SwatchPicker, SwatchLegend"
      intro="Fourteen swatch colours (swatches.css) to tell people or things apart, each readable with white text in light and dark and with every palette. autoSwatch(id) gives a stable colour until someone picks one."
    >
      <Example
        code={`<SwatchLegend items={team.map((p) => ({ key: p.id, label: p.name, color: p.color, onClick: () => edit(p.id) }))} />
<SwatchPicker value={color} onChange={setColor} taken={{ rose: ["Jan"] }} aria-label="Tereza's colour" />
<WeekGrid events={[{ …, color: swatchVar("teal"), colorForeground: SWATCH_FOREGROUND }]} />`}
      >
        <div className="space-y-4">
          <SwatchLegend items={TEAM.map((name) => ({ key: name, label: name, color: colors[name]!, onClick: () => setEditing(name) }))} />
          <div className="max-w-sm space-y-1">
            <p className="text-sm font-medium">{editing}'s colour (faded ones are taken)</p>
            <SwatchPicker value={colors[editing]!} onChange={(c) => setColors({ ...colors, [editing]: c })} taken={taken} aria-label={`${editing}'s colour`} />
          </div>
          <WeekGrid
            days={[monday, addDays(monday, 1)]}
            startHour={9}
            endHour={13}
            hourHeight={36}
            events={TEAM.slice(0, 4).map((name, i) => ({
              id: name,
              date: addDays(monday, i % 2),
              time: `${String(9 + Math.floor(i / 2) * 2).padStart(2, "0")}:00`,
              durationMinutes: 90,
              title: name,
              color: swatchVar(colors[name]!),
              colorForeground: SWATCH_FOREGROUND,
            }))}
          />
          <p className="text-xs text-muted-foreground">
            All {SWATCHES.length}: {SWATCHES.join(", ")}.
          </p>
        </div>
      </Example>
    </Section>
  );
}

function FilterChipsSection() {
  const [level, setLevel] = useState<"beginners" | "intermediate" | "advanced" | null>(null);
  const courses = [
    { name: "Puppies", level: "beginners" },
    { name: "Recall basics", level: "beginners" },
    { name: "Agility A", level: "advanced" },
    { name: "Scent work", level: "intermediate" },
  ];
  return (
    <Section
      id="filterchips"
      title="FilterChips"
      intro="One-tap filters for a short list of values, with “any” to clear. Hidden when there's only one value to choose."
    >
      <Example
        code={`<FilterChips label="Level" anyLabel="Any" value={level} onChange={setLevel} options={[{ value: "beginners", label: "Beginners" }, …]} />`}
      >
        <div className="space-y-3">
          <FilterChips
            label="Level"
            anyLabel="Any"
            value={level}
            onChange={setLevel}
            options={[
              { value: "beginners", label: "Beginners" },
              { value: "intermediate", label: "Intermediate" },
              { value: "advanced", label: "Advanced" },
            ]}
          />
          <ul className="text-sm">
            {courses
              .filter((c) => !level || c.level === level)
              .map((c) => (
                <li key={c.name}>{c.name}</li>
              ))}
          </ul>
        </div>
      </Example>
    </Section>
  );
}

const MANY = Array.from({ length: 5000 }, (_, i) => ({
  id: i + 1,
  name: `Session ${i + 1}`,
  note: i % 7 === 0 ? "A longer row: rows can differ in height, each is measured once drawn." : null,
}));

function Virtual() {
  const [query, setQuery] = useState("");
  const items = MANY.filter((r) => matchesSearch(query, r.name, r.note));
  return (
    <Section
      id="virtual"
      title="VirtualList"
      intro="A long list that draws only the rows on screen, scrolling with the page. Below `threshold` (100) rows it's a plain list. Here: 5000 rows, filtered with matchesSearch."
    >
      <Example code={`<VirtualList items={rows} rowKey={(r) => r.id} aria-label="Sessions">{(r) => <Row row={r} />}</VirtualList>`}>
        <div className="space-y-2">
          <Input aria-label="Filter rows" placeholder="Filter, e.g. 4999" value={query} onChange={(e) => setQuery(e.target.value)} className="max-w-xs" />
          <p className="text-xs text-muted-foreground">{items.length} rows</p>
          <VirtualList items={items} rowKey={(r) => r.id} aria-label="Sessions">
            {(r) => (
              <div className="px-3 py-2 text-sm">
                <span className="font-medium">{r.name}</span>
                {r.note && <p className="text-muted-foreground">{r.note}</p>}
              </div>
            )}
          </VirtualList>
        </div>
      </Example>
    </Section>
  );
}

// --- sections -------------------------------------------------------------------------

function Buttons() {
  const [count, setCount] = useState(0);
  return (
    <Section
      id="buttons"
      title="Button"
      intro="Actions. One default (primary) button per area; secondary for the rest, ghost in lists and toolbars, destructive to delete, link inside text."
    >
      <Example
        title="Variants"
        code={`<Button>Save</Button>
<Button variant="secondary">Cancel</Button>
<Button variant="ghost">Edit</Button>
<Button variant="destructive">Delete</Button>
<Button variant="link">Learn more</Button>`}
      >
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => setCount(count + 1)}>Save {count > 0 && `(${count})`}</Button>
          <Button variant="secondary">Cancel</Button>
          <Button variant="ghost">Edit</Button>
          <Button variant="destructive">Delete</Button>
          <Button variant="link">Learn more</Button>
        </div>
      </Example>
      <Example
        title="Sizes, icons, disabled, as a link"
        code={`<Button size="sm">Small</Button>
<Button size="lg">Large</Button>
<Button size="icon" aria-label="Add"><Plus /></Button>
<Button><Mail /> With icon</Button>
<Button disabled>Disabled</Button>
<Button asChild variant="secondary"><a href="/ui#buttons">A link</a></Button>`}
      >
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm">Small</Button>
          <Button>Default</Button>
          <Button size="lg">Large</Button>
          <Button size="icon" aria-label="Add">
            <Plus className="size-4" />
          </Button>
          <Button>
            <Mail className="size-4" /> With icon
          </Button>
          <Button disabled>Disabled</Button>
          <Button asChild variant="secondary">
            <a href="#buttons">A link</a>
          </Button>
        </div>
      </Example>
    </Section>
  );
}

function Badges() {
  return (
    <Section
      id="badges"
      title="Badge and StatusBadge"
      intro="Badge labels a thing (a tag, archived). StatusBadge says how something is doing, in a tone: a dot for dense tables, a pill elsewhere."
    >
      <Example
        code={`<Badge>New</Badge>
<Badge variant="secondary">recall</Badge>
<Badge variant="outline">Archived</Badge>
<Badge variant="destructive">Overdue</Badge>`}
      >
        <div className="flex flex-wrap gap-2">
          <Badge>New</Badge>
          <Badge variant="secondary">recall</Badge>
          <Badge variant="outline">Archived</Badge>
          <Badge variant="destructive">Overdue</Badge>
        </div>
      </Example>
      <Example
        code={`<StatusBadge tone="ok">Sent</StatusBadge>
<StatusBadge tone="busy">Sending</StatusBadge>
<StatusBadge tone="warn" variant="pill">Held</StatusBadge>`}
      >
        <div className="space-y-3">
          <div className="flex flex-wrap gap-4">
            {(["ok", "warn", "error", "busy", "idle"] as const).map((tone) => (
              <StatusBadge key={tone} tone={tone}>
                {tone}
              </StatusBadge>
            ))}
          </div>
          <div className="flex flex-wrap gap-2">
            {(["ok", "warn", "error", "busy", "idle"] as const).map((tone) => (
              <StatusBadge key={tone} tone={tone} variant="pill">
                {tone}
              </StatusBadge>
            ))}
          </div>
        </div>
      </Example>
    </Section>
  );
}

function Alerts() {
  return (
    <Section
      id="alerts"
      title="Alert"
      intro="A message about the page: an error after an action, a warning, a hint. Not for every validation message (Field has its own error)."
    >
      <Example
        code={`<Alert variant="warning">
  <AlertTitle>No mail server</AlertTitle>
  <AlertDescription>Emails wait until one is set up.</AlertDescription>
</Alert>`}
      >
        <div className="space-y-3">
          <Alert>
            <AlertTitle>Default</AlertTitle>
            <AlertDescription>Something worth knowing about this page.</AlertDescription>
          </Alert>
          <Alert variant="info">
            <AlertTitle>Info</AlertTitle>
            <AlertDescription>The calendar app checks for changes every few hours.</AlertDescription>
          </Alert>
          <Alert variant="success">
            <AlertTitle>Success</AlertTitle>
            <AlertDescription>The course plan was sent to 12 clients.</AlertDescription>
          </Alert>
          <Alert variant="warning">
            <AlertTitle>Warning</AlertTitle>
            <AlertDescription>No mail server is set up: emails wait until one is.</AlertDescription>
          </Alert>
          <Alert variant="destructive">
            <AlertTitle>Error</AlertTitle>
            <AlertDescription>Something went wrong. Try again.</AlertDescription>
          </Alert>
        </div>
      </Example>
    </Section>
  );
}

function Cards() {
  return (
    <Section
      id="cards"
      title="Card, StatTile, EmptyState"
      intro="Cards group a thing's content. StatTile shows one number for dashboards. EmptyState replaces a list with nothing in it, with the next step."
    >
      <Example
        code={`<Card>
  <CardHeader><CardTitle>Spring course</CardTitle><CardDescription>…</CardDescription></CardHeader>
  <CardContent>…</CardContent>
  <CardFooter><Button>Open</Button></CardFooter>
</Card>`}
      >
        <Card className="max-w-sm">
          <CardHeader>
            <CardTitle>Spring course</CardTitle>
            <CardDescription>Puppies and beginners, March to May.</CardDescription>
          </CardHeader>
          <CardContent className="text-sm">8 sessions · 12 dogs · Hall 1</CardContent>
          <CardFooter className="gap-2">
            <Button size="sm">Open</Button>
            <Button size="sm" variant="ghost">
              Archive
            </Button>
          </CardFooter>
        </Card>
      </Example>
      <Example code={`<StatTile label="Open tasks" value="14" detail="3 overdue" />`}>
        <div className="grid gap-3 sm:grid-cols-3">
          <StatTile label="Open tasks" value="14" detail="3 overdue" />
          <StatTile label="Clients" value="128" detail="+6 this month" />
          <StatTile label="Revenue" value={formatMoney(48_250, "CZK", "cs-CZ")} detail="May" />
        </div>
      </Example>
      <Example
        code={`<EmptyState icon={<Inbox />} title="No emails yet" action={<Button>Write one</Button>}>
  Emails you send to clients appear here.
</EmptyState>`}
      >
        <EmptyState icon={<Inbox className="size-8" />} title="No emails yet" action={<Button size="sm">Write one</Button>}>
          Emails you send to clients appear here.
        </EmptyState>
      </Example>
    </Section>
  );
}

function Forms() {
  const [name, setName] = useState("");
  return (
    <Section
      id="forms"
      title="Input, Textarea, Field, Label"
      intro="Field wires a label, a hint and an error to its control (id and aria-describedby), so forms stay accessible without juggling ids."
    >
      <Example
        code={`<Field label="Dog's name" hint="As the owner calls it." error={name ? undefined : "Required"}>
  <Input value={name} onChange={(e) => setName(e.target.value)} />
</Field>
<Field label="Notes"><Textarea rows={3} /></Field>`}
      >
        <div className="grid max-w-md gap-4">
          <Field label="Dog's name" hint="As the owner calls it." error={name ? undefined : "Required"}>
            <Input value={name} placeholder="Rex" onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label="Notes">
            <Textarea rows={3} placeholder="Anything the trainer should know…" />
          </Field>
          <div className="flex items-center gap-2">
            <Label htmlFor="plain">A plain Label</Label>
            <Input id="plain" className="max-w-40" disabled placeholder="disabled" />
          </div>
        </div>
      </Example>
    </Section>
  );
}

function Numbers() {
  const [minutes, setMinutes] = useState(60);
  const [price, setPrice] = useState(450);
  return (
    <Section id="number" title="NumberInput" intro="Numbers without the browser's spinner quirks: clamps to min and max, optional steppers and a unit.">
      <Example code={`<NumberInput value={minutes} onValueChange={setMinutes} min={15} max={240} step={15} steppers suffix="min" />`}>
        <div className="flex flex-wrap gap-4">
          <Field label="Length">
            <NumberInput value={minutes} onValueChange={setMinutes} min={15} max={240} step={15} steppers suffix="min" />
          </Field>
          <Field label="Price">
            <NumberInput value={price} onValueChange={setPrice} min={0} suffix="Kč" />
          </Field>
        </div>
      </Example>
    </Section>
  );
}

function ToastSection() {
  const toast = useToast();
  return (
    <Section
      id="toast"
      title="Toast, useToast"
      intro="Short messages that close by themselves (paused while hovered), announced to screen readers. Mount <ToastProvider> once; useToast() is a harmless no-op without it, so modules can call it in any app. The notification bell uses it for notifications that arrive while the app is open."
    >
      <Example
        code={`const toast = useToast();
toast({ title: "Saved" });
toast({ title: "Sent to Anna", description: "Notes from today.", variant: "success", action: { label: "Undo", onClick: undo } });
toast({ title: "Couldn't save", description: "Try again.", variant: "destructive", duration: 0 });   // stays until closed`}
      >
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" onClick={() => toast({ title: "Saved" })}>
            Plain
          </Button>
          <Button
            variant="secondary"
            onClick={() =>
              toast({
                title: "Sent to Anna",
                description: "Notes from today.",
                variant: "success",
                action: { label: "Undo", onClick: () => toast({ title: "Undone" }) },
              })
            }
          >
            With an action
          </Button>
          <Button variant="secondary" onClick={() => toast({ title: "Couldn't save", description: "Try again.", variant: "destructive", duration: 0 })}>
            Error (stays)
          </Button>
        </div>
      </Example>
    </Section>
  );
}

const INTAKE: FormFieldSpec[] = [
  { key: "intro", label: "Before the first lesson", kind: "info", help: "A few questions so the trainer knows your dog. Two minutes." },
  { key: "dog", label: "Dog's name", kind: "text", required: true },
  { key: "born", label: "Born", kind: "date" },
  { key: "size", label: "Size", kind: "choice", choices: ["Small", "Medium", "Large"] },
  { key: "goals", label: "What to work on", kind: "multiChoice", choices: ["Recall", "Lead walking", "Calm at home", "Agility"] },
  { key: "photos", label: "Photos from lessons on our website?", kind: "yesNo" },
  { key: "agree", label: "I've read and agree to the studio's terms", kind: "yesNo", required: true },
  { key: "sign", label: "Signature", kind: "signature", required: true },
];

function FormFieldsSection() {
  const [values, setValues] = useState<FormValues>({ dog: "Rex" });
  const [built, setBuilt] = useState<FormFieldSpec[]>(INTAKE.slice(1, 4));
  const [tried, setTried] = useState<FormValues>({});
  return (
    <Section
      id="formfields"
      title="FormFields, FormFieldsEditor"
      intro="A form from data, for forms people build themselves (the forms module's builder, the portal's forms): each field's control by its kind. A required yes/no is a box to tick; a signature is the typed full name. @hakeee/module-kit/forms checks the answers the same way on the server."
    >
      <Example
        code={`<FormFields fields={fields} values={values} onChange={setValues} errors={{ dog: "Please fill this in." }}
  labels={{ required: "required", signHint: "Type your full name to sign.", choose: "Choose…", yes: "Yes", no: "No" }} />`}
      >
        <div className="grid gap-6 md:grid-cols-2">
          <FormFields fields={INTAKE} values={values} onChange={setValues} errors={values.dog ? {} : { dog: "Please fill this in." }} />
          <pre className="overflow-auto rounded-md bg-muted p-3 text-xs">{JSON.stringify(values, null, 2)}</pre>
        </div>
      </Example>
      <Example
        title="FormFieldsEditor: building the fields"
        code={`<FormFieldsEditor fields={fields} onChange={setFields} kinds={["text", "number", "date", "choice"]} />   // fieldsComplete(fields) before saving`}
      >
        <div className="grid gap-6 md:grid-cols-2">
          <FormFieldsEditor fields={built} onChange={setBuilt} />
          <FormFields fields={built.filter((f) => f.label.trim())} values={tried} onChange={setTried} />
        </div>
      </Example>
    </Section>
  );
}

function Choices() {
  const [checked, setChecked] = useState(true);
  const [size, setSize] = useState("medium");
  const [view, setView] = useState<"week" | "month" | "list">("week");
  const [plan, setPlan] = useState("group");
  return (
    <Section
      id="choices"
      title="Checkbox, Select, SegmentedControl, ChoiceTile"
      intro="Checkbox for yes/no, Select for one of many, SegmentedControl for 2–4 views of the same thing, ChoiceTile for a choice that needs explaining."
    >
      <Example
        code={`<label className="flex items-center gap-2"><Checkbox checked={checked} onCheckedChange={(v) => setChecked(v === true)} /> Remind me</label>
<Select value={size} onValueChange={setSize}>
  <SelectTrigger><SelectValue /></SelectTrigger>
  <SelectContent><SelectItem value="small">Small</SelectItem>…</SelectContent>
</Select>`}
      >
        <div className="flex flex-wrap items-center gap-6">
          <label className="flex items-center gap-2 text-sm">
            <Checkbox checked={checked} onCheckedChange={(v) => setChecked(v === true)} /> Remind me the day before
          </label>
          <div className="w-48">
            <Select value={size} onValueChange={setSize}>
              <SelectTrigger aria-label="Dog size">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="small">Small</SelectItem>
                <SelectItem value="medium">Medium</SelectItem>
                <SelectItem value="large">Large</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>
      </Example>
      <Example
        code={`<SegmentedControl aria-label="View" value={view} onValueChange={setView}
  options={[{ value: "week", label: "Week" }, { value: "month", label: "Month" }, { value: "list", label: "List" }]} />`}
      >
        <SegmentedControl
          aria-label="View"
          value={view}
          onValueChange={setView}
          options={[
            { value: "week", label: "Week" },
            { value: "month", label: "Month" },
            { value: "list", label: "List" },
          ]}
        />
      </Example>
      <Example
        code={`<ChoiceTile title="Group lessons" detail="Up to 8 dogs, 60 minutes" icon={<Users />} selected={plan === "group"} onClick={() => setPlan("group")} />`}
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <ChoiceTile
            title="Group lessons"
            detail="Up to 8 dogs, 60 minutes"
            icon={<Users className="size-5" />}
            selected={plan === "group"}
            onClick={() => setPlan("group")}
          />
          <ChoiceTile
            title="Private lessons"
            detail="One dog, at your place"
            icon={<Dog className="size-5" />}
            selected={plan === "private"}
            onClick={() => setPlan("private")}
          />
        </div>
      </Example>
    </Section>
  );
}

const BREEDS = ["Border Collie", "Labrador Retriever", "German Shepherd", "Golden Retriever", "Beagle", "Poodle", "Dachshund", "Czechoslovakian Wolfdog"];

function ComboboxSection() {
  const [value, setValue] = useState<ComboboxOption | null>(null);
  const [query, setQuery] = useState("");
  const [extra, setExtra] = useState<string[]>([]);
  const options = useMemo(
    () =>
      [...BREEDS, ...extra]
        .filter((b) => b.toLowerCase().includes(query.toLowerCase()))
        .map((b) => ({ value: b, label: b, ...(b.includes("Retriever") ? { hint: "retriever" } : {}) })),
    [query, extra],
  );
  return (
    <Section
      id="combobox"
      title="Combobox"
      intro="Search a long list as you type; the caller filters (often on the server) and can offer to create what's missing."
    >
      <Example
        code={`<Combobox aria-label="Breed" value={value} onChange={setValue} options={options} query={query} onQueryChange={setQuery}
  createLabel={(q) => \`Add “\${q}”\`} onCreate={(q) => add(q)} />`}
      >
        <div className="max-w-sm space-y-2">
          <Combobox
            aria-label="Breed"
            value={value}
            onChange={setValue}
            options={options}
            query={query}
            onQueryChange={setQuery}
            placeholder="Search breeds…"
            createLabel={(q) => `Add “${q}”`}
            onCreate={(q) => {
              setExtra([...extra, q]);
              setValue({ value: q, label: q });
            }}
          />
          <p className="text-sm text-muted-foreground">Chosen: {value?.label ?? "nothing"}</p>
        </div>
      </Example>
    </Section>
  );
}

function Dates() {
  const today = todayIso();
  const [range, setRange] = useState<DateRange>({ from: startOfWeek(today), to: addDays(startOfWeek(today), 6) });
  const [month, setMonth] = useState(today);
  const [selected, setSelected] = useState(today);
  const busy = new Set([addDays(today, 1), addDays(today, 3), addDays(today, 8)]);
  return (
    <Section id="dates" title="DateRangePicker, MonthGrid" intro="Dates are ISO strings (YYYY-MM-DD) everywhere, so they never shift with time zones.">
      <Example code={`<DateRangePicker value={range} onValueChange={setRange} />`}>
        <DateRangePicker value={range} onValueChange={setRange} />
        <p className="mt-2 text-sm text-muted-foreground">
          {range.from} – {range.to}
        </p>
      </Example>
      <Example
        code={`<MonthGrid month={month} onMonthChange={setMonth} selected={selected} onSelect={setSelected} renderDay={(d) => busy.has(d) && <span className="size-1.5 rounded-full bg-primary" />} />`}
      >
        <div className="max-w-sm">
          <MonthGrid
            month={month}
            onMonthChange={setMonth}
            selected={selected}
            onSelect={setSelected}
            renderDay={(d) => (busy.has(d) ? <span className="mx-auto block size-1.5 rounded-full bg-primary" /> : null)}
          />
          <p className="mt-2 text-sm text-muted-foreground">Selected: {formatDate(selected)}</p>
        </div>
      </Example>
    </Section>
  );
}

// --- planner parts (from HodyPesTracker's schedule and planner) ---

/** A week of sessions for the schedule examples, in swatch colours per trainer. */
function weekEvents(monday: string) {
  const trainer = { hana: swatchVar("sage"), jan: swatchVar("rose"), tereza: swatchVar("sky") };
  return [
    {
      id: "a",
      date: monday,
      time: "09:00",
      durationMinutes: 60,
      title: "Puppies",
      subtitle: "Tereza · Hall 1",
      color: trainer.tereza,
      colorForeground: SWATCH_FOREGROUND,
    },
    {
      id: "b",
      date: monday,
      time: "17:30",
      durationMinutes: 90,
      title: "Agility A",
      subtitle: "Hana and Jan · Field",
      color: stripes([trainer.hana, trainer.jan])!,
      colorForeground: SWATCH_FOREGROUND,
    },
    {
      id: "c",
      date: addDays(monday, 2),
      time: "10:00",
      durationMinutes: 60,
      title: "Private: Rex",
      subtitle: "Jan",
      color: trainer.jan,
      colorForeground: SWATCH_FOREGROUND,
      warning: true,
    },
    { id: "d", date: addDays(monday, 3), time: "16:00", durationMinutes: 60, title: "Scent work", subtitle: "Cancelled", tone: "cancelled" as const },
  ];
}

function Schedule() {
  const [week, setWeek] = useState(startOfWeek(todayIso()));
  const days = Array.from({ length: 7 }, (_, i) => addDays(week, i));
  const events = weekEvents(startOfWeek(todayIso())).filter((e) => days.includes(e.date));
  return (
    <Section
      id="schedule"
      title="DateNavigator, AgendaList"
      intro="A week to look at: DateNavigator moves by day, week or month. Phones get AgendaList, larger screens WeekGrid, with the same events (resize the window). Two trainers share one session: stripes() of their colours."
    >
      <Example
        code={`<DateNavigator value={week} onChange={setWeek} unit="week" />
<AgendaList className="md:hidden" days={days} events={events} onSelect={open} />
<WeekGrid className="max-md:hidden" days={days} events={events} onSelect={open} />
// color: stripes([swatchVar("sage"), swatchVar("rose")])`}
      >
        <div className="space-y-3">
          <DateNavigator value={week} onChange={setWeek} unit="week" />
          <AgendaList className="md:hidden" days={days} events={events} />
          <WeekGrid className="max-md:hidden" days={days} events={events} startHour={8} endHour={19} hourHeight={36} />
        </div>
      </Example>
    </Section>
  );
}

function TimelineSection() {
  const monday = startOfWeek(todayIso());
  const week = (n: number) => addDays(monday, 7 * n);
  // A course term: weekly sessions numbered, every fourth week off.
  const term = (from: number, sessions: number) => {
    const marks = [];
    let n = 0;
    for (let w = from; n < sessions; w++) marks.push((w - from + 1) % 4 === 0 ? { date: week(w), kind: "off" as const } : { date: week(w), text: ++n });
    return { start: week(from), end: marks.at(-1)!.date, marks };
  };
  const courses: TimelineRow[] = [
    {
      id: "puppies",
      label: "Puppies",
      detail: "Mon 09:00",
      bars: [
        { id: "p1", ...term(-6, 6), color: swatchVar("sky"), tag: "8/8", tagTone: "destructive" },
        { id: "p2", ...term(3, 6), color: swatchVar("sky"), tag: "3/8" },
      ],
    },
    {
      id: "agility",
      label: "Agility A",
      detail: "Mon 17:30 + Sat 10:00",
      bars: [
        { id: "a1", ...term(-2, 9), color: stripes([swatchVar("sage"), swatchVar("rose")]), tag: "10/12" },
        { id: "a2", ...term(0, 6), color: swatchVar("rose"), tag: "Sat · 4/10" },
      ],
    },
    {
      id: "scent",
      label: "Scent work",
      detail: <span className="text-primary">Plan the next term</span>,
      bars: [{ id: "s1", ...term(-10, 8), color: swatchVar("amber"), tag: "6/6", muted: true }],
    },
  ];
  const day = (n: number) => addDays(todayIso(), n);
  const projects: TimelineRow[] = [
    {
      id: "site",
      label: "New website",
      detail: "4 tasks",
      bars: [
        { id: "w1", start: day(-6), end: day(-1), text: "Photos", color: swatchVar("teal"), tag: "overdue", tagTone: "destructive" },
        { id: "w2", start: day(-2), end: day(9), text: "Price list page", color: swatchVar("plum") },
        { id: "w3", start: day(3), end: day(14), text: "Booking form", color: swatchVar("teal") },
      ],
    },
    {
      id: "course",
      label: "Spring course",
      detail: "3 tasks",
      bars: [
        { id: "c1", start: day(-10), end: day(-4), text: "Set the price", color: swatchVar("olive"), muted: true },
        { id: "c2", start: day(-1), end: day(5), text: "Write the plan", color: swatchVar("sky") },
      ],
    },
  ];
  return (
    <Section
      id="timeline"
      title="Timeline"
      intro="Rows of bars over weeks or days, with earlier / today / later. Course terms (from HodyPesTracker's planner): sessions numbered, weeks off hatched, places taken in the tag, parallel runs on their own lane. Or tasks of projects by day, the way the tasks module's Timeline view uses it. Editing is opt-in: with onBarChange and onCreate it's a planner, like a calendar."
    >
      <Example
        title="By week: course terms"
        code={`<Timeline title="Course terms" rows={[{ id, label: "Puppies", detail: "Mon 09:00", bars: [
  { id, start, end, color: swatchVar("sky"), tag: "8/8", tagTone: "destructive",
    marks: [{ date: week1, text: 1 }, { date: week4, kind: "off" }, …], onClick: () => open(term) },
] }]} legend={<TimelineLegendItem sample={HATCH}>Week off</TimelineLegendItem>} />`}
      >
        <Timeline
          title="Course terms"
          rows={courses}
          legend={
            <>
              <TimelineLegendItem sample={swatchVar("sky")}>Session, in the trainer's colour</TimelineLegendItem>
              <TimelineLegendItem sample={HATCH}>Week off</TimelineLegendItem>
              <TimelineLegendItem sample="color-mix(in oklch, var(--primary) 15%, transparent)">This week</TimelineLegendItem>
            </>
          }
        />
      </Example>
      <Example
        title="By day: tasks of projects, with what waits for what"
        code={`<Timeline unit="day" rows={[{ id, label: "New website", bars: [{ id, start, end, text: "Photos", color: swatchVar("teal"), tag: "overdue" }] }]}
  links={[{ from: "w2", to: "w3" }]} />   // an arrow; red when the second starts before the first ends`}
      >
        <Timeline
          unit="day"
          columns={28}
          rows={projects}
          links={[
            { from: "w1", to: "w2" },
            { from: "w2", to: "w3" },
          ]}
        />
      </Example>
      <Planner />
    </Section>
  );
}

/** The timeline as a planner: bars dragged, resized and moved between people, new ones drawn on empty space. */
function Planner() {
  const day = (n: number) => addDays(todayIso(), n);
  const people = [
    { id: "hana", label: "Hana", color: swatchVar("sage") },
    { id: "jan", label: "Jan", color: swatchVar("rose") },
    { id: "tereza", label: "Tereza", color: swatchVar("sky") },
  ];
  const [tasks, setTasks] = useState([
    { id: 1, person: "hana", text: "Course plan", start: day(-2), end: day(3) },
    { id: 2, person: "jan", text: "Book the hall", start: day(1), end: day(4) },
    { id: 3, person: "jan", text: "Flyers", start: day(6), end: day(9) },
    { id: 4, person: "tereza", text: "Photos", start: day(0), end: day(10) },
  ]);
  const [said, setSaid] = useState("Drag a bar, its ends, or across empty space.");
  const rows: TimelineRow[] = [
    {
      id: "project",
      label: "The project",
      locked: true,
      bars: [{ id: "project", start: day(-3), end: day(14), text: "Spring course", color: "var(--muted-foreground)" }],
    },
    ...people.map((p) => ({
      id: p.id,
      label: p.label,
      bars: tasks.filter((t) => t.person === p.id).map((t) => ({ id: t.id, start: t.start, end: t.end, text: t.text, color: p.color, editable: true })),
    })),
  ];
  return (
    <Example
      title="Editable: a planner"
      code={`<Timeline unit="day" rows={rows} rowChange
  onBarChange={(bar, { start, end, rowId }) => save(bar.id, { start, end, person: rowId })}
  onCreate={(rowId, { start, end }) => openNewTask({ person: rowId, start, end })} />
// bars: { …, editable: true }; rows that take nothing: { …, locked: true }`}
    >
      <div className="space-y-2">
        <Timeline
          unit="day"
          columns={21}
          before={3}
          rows={rows}
          rowChange
          onBarChange={(bar, change) => {
            setTasks((all) => all.map((t) => (t.id === bar.id ? { ...t, start: change.start, end: change.end, person: String(change.rowId) } : t)));
            setSaid(`Moved "${String(bar.text)}" to ${change.start} – ${change.end}, ${people.find((p) => p.id === change.rowId)?.label}.`);
          }}
          onCreate={(rowId, range) => {
            setTasks((all) => [...all, { id: Math.max(0, ...all.map((t) => t.id)) + 1, person: String(rowId), text: "New task", ...range }]);
            setSaid(`New task for ${people.find((p) => p.id === rowId)?.label}, ${range.start} – ${range.end}.`);
          }}
          legend={<span>Alt + arrows move a focused bar; Alt + Shift + arrows its end; Escape cancels a drag.</span>}
        />
        <p className="text-sm text-muted-foreground">{said}</p>
      </div>
    </Example>
  );
}

function Availability() {
  const [slot, setSlot] = useState({ time: "10:00", durationMinutes: 60 });
  return (
    <Section
      id="availability"
      title="AvailabilityGrid"
      intro="Who's free, like a meeting planner (from HodyPesTracker's planner): a row per person and room, busy blocks over the day. The slot being planned is outlined; a chosen person busy then says so. Tap a free spot to move the slot."
    >
      <Example
        code={`<AvailabilityGrid slot={{ time: "10:00", durationMinutes: 60 }} onPick={(time) => setTime(time)}
  rows={[{ id: "jan", label: "Jan", color: swatchVar("rose"), highlighted: true, busy: [{ id: 1, time: "10:30", durationMinutes: 60, title: "Private: Rex" }] }, …]} />`}
      >
        <div className="space-y-2">
          <AvailabilityGrid
            slot={slot}
            onPick={(time) => setSlot({ ...slot, time })}
            rows={[
              {
                id: "jan",
                label: "Jan",
                color: swatchVar("rose"),
                highlighted: true,
                busy: [
                  { id: 1, time: "10:30", durationMinutes: 60, title: "Private: Rex" },
                  { id: 2, time: "17:30", durationMinutes: 90, title: "Agility A" },
                ],
              },
              { id: "tereza", label: "Tereza", color: swatchVar("sky"), busy: [{ id: 3, time: "09:00", durationMinutes: 60, title: "Puppies" }] },
              { id: "hana", label: "Hana", color: swatchVar("sage"), busy: [{ id: 4, time: "17:30", durationMinutes: 90, title: "Agility A" }] },
              {
                id: "hall",
                label: "Hall 1",
                icon: <MapPin className="h-3 w-3 shrink-0 text-muted-foreground" />,
                busy: [{ id: 5, time: "09:00", durationMinutes: 60, title: "Puppies", color: swatchVar("sky") }],
              },
            ]}
          />
          <p className="text-sm text-muted-foreground">Planned: {slot.time}, 60 min</p>
        </div>
      </Example>
    </Section>
  );
}

function Week() {
  const monday = startOfWeek(todayIso());
  const days = Array.from({ length: 5 }, (_, i) => addDays(monday, i));
  const [picked, setPicked] = useState<string>("Click an event or an empty slot.");
  const events: WeekGridEvent[] = [
    { id: "1", date: days[0]!, time: "09:00", durationMinutes: 60, title: "Puppies", subtitle: "Hall 1", tone: "primary" },
    { id: "2", date: days[0]!, time: "17:30", durationMinutes: 90, title: "Agility A", subtitle: "Field", tone: "muted" },
    { id: "3", date: days[2]!, time: "10:00", durationMinutes: 60, title: "Private: Rex", tone: "primary", warning: true },
    { id: "4", date: days[2]!, time: "10:30", durationMinutes: 60, title: "Private: Luna", tone: "primary", warning: true },
    { id: "5", date: days[3]!, time: "16:00", durationMinutes: 60, title: "Cancelled class", tone: "cancelled" },
    { id: "6", date: days[4]!, time: "13:00", durationMinutes: 120, title: "Seminar", subtitle: "Tereza", color: "var(--info)", colorForeground: "white" },
  ];
  return (
    <Section
      id="week"
      title="WeekGrid"
      intro="A week of timed events: tones for mine and others', warnings for clashes, own colours per person, and clicks on events or empty slots."
    >
      <Example
        code={`<WeekGrid days={days} events={events} startHour={8} endHour={19} onSelect={(e) => open(e.id)} onSlotClick={(date, time) => create(date, time)} />`}
      >
        <WeekGrid
          days={days}
          events={events}
          startHour={8}
          endHour={19}
          hourHeight={40}
          onSelect={(e) => setPicked(`Event: ${String(e.title)}`)}
          onSlotClick={(date, time) => setPicked(`Empty slot: ${date} ${time}`)}
        />
        <p className="mt-2 text-sm text-muted-foreground">{picked}</p>
      </Example>
    </Section>
  );
}

function TabsSection() {
  return (
    <Section id="tabs" title="Tabs" intro="Parts of one thing that don't all fit at once (a client's notes, files, emails).">
      <Example
        code={`<Tabs defaultValue="notes">
  <TabsList><TabsTrigger value="notes">Notes</TabsTrigger><TabsTrigger value="files">Files</TabsTrigger></TabsList>
  <TabsContent value="notes">…</TabsContent>
</Tabs>`}
      >
        <Tabs defaultValue="notes">
          <TabsList>
            <TabsTrigger value="notes">Notes</TabsTrigger>
            <TabsTrigger value="files">Files</TabsTrigger>
            <TabsTrigger value="emails">Emails</TabsTrigger>
          </TabsList>
          <TabsContent value="notes" className="pt-3 text-sm">
            Rex is nervous around bikes.
          </TabsContent>
          <TabsContent value="files" className="pt-3 text-sm">
            contract.pdf, training-plan.txt
          </TabsContent>
          <TabsContent value="emails" className="pt-3 text-sm">
            2 emails sent.
          </TabsContent>
        </Tabs>
      </Example>
    </Section>
  );
}

function Overlays() {
  const confirm = useConfirm();
  const [answer, setAnswer] = useState<string>("");
  return (
    <Section
      id="overlays"
      title="Dialog, Sheet, Popover, DropdownMenu, useConfirm"
      intro="Dialog for a focused task, Sheet for details beside a list (the task board uses it), Popover for a small panel by its button (DataTable's column options), DropdownMenu for commands (row actions), useConfirm instead of window.confirm."
    >
      <Example
        code={`<Dialog>
  <DialogTrigger asChild><Button>New client</Button></DialogTrigger>
  <DialogContent>
    <DialogHeader><DialogTitle>New client</DialogTitle><DialogDescription>…</DialogDescription></DialogHeader>
    …
  </DialogContent>
</Dialog>`}
      >
        <div className="flex flex-wrap gap-2">
          <Dialog>
            <DialogTrigger asChild>
              <Button>Open a dialog</Button>
            </DialogTrigger>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>New client</DialogTitle>
                <DialogDescription>Their details; the dog comes next.</DialogDescription>
              </DialogHeader>
              <Field label="Name">
                <Input autoFocus />
              </Field>
              <DialogFooter>
                <Button>Create</Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
          <Sheet>
            <SheetTrigger asChild>
              <Button variant="secondary">Open a sheet</Button>
            </SheetTrigger>
            <SheetContent>
              <SheetHeader>
                <SheetTitle>Book the hall for Saturdays</SheetTitle>
                <SheetDescription>Spring course · due in 2 days</SheetDescription>
              </SheetHeader>
              <p className="mt-4 text-sm">Details of the thing clicked in the list go here.</p>
            </SheetContent>
          </Sheet>
        </div>
      </Example>
      <Example
        code={`<Popover><PopoverTrigger asChild><Button>Filter</Button></PopoverTrigger><PopoverContent>…</PopoverContent></Popover>
<DropdownMenu>
  <DropdownMenuTrigger asChild><Button>Actions</Button></DropdownMenuTrigger>
  <DropdownMenuContent>
    <DropdownMenuItem onSelect={edit}><Pencil /> Edit</DropdownMenuItem>
    <DropdownMenuSeparator />
    <DropdownMenuItem destructive onSelect={remove}><Trash2 /> Delete</DropdownMenuItem>
  </DropdownMenuContent>
</DropdownMenu>`}
      >
        <div className="flex flex-wrap items-center gap-2">
          <Popover>
            <PopoverTrigger asChild>
              <Button variant="secondary">Open a popover</Button>
            </PopoverTrigger>
            <PopoverContent className="space-y-2">
              <p className="font-medium">Only paid</p>
              <Field label="At least (CZK)">
                <Input type="number" defaultValue={1000} />
              </Field>
            </PopoverContent>
          </Popover>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="secondary">Actions</Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              <DropdownMenuItem onSelect={() => setAnswer("Edit chosen.")}>
                <Pencil /> Edit
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => setAnswer("Email chosen.")}>
                <Mail /> Email
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem destructive onSelect={() => setAnswer("Delete chosen.")}>
                <Trash2 /> Delete
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </Example>
      <Example
        code={`const confirm = useConfirm(); // needs <ConfirmProvider> once
if (await confirm({ title: "Delete Rex's file?", description: "This can't be undone.", confirmLabel: "Delete", destructive: true })) remove();`}
      >
        <div className="flex items-center gap-3">
          <Button
            variant="destructive"
            onClick={async () =>
              setAnswer(
                (await confirm({ title: "Delete Rex's file?", description: "This can't be undone.", confirmLabel: "Delete", destructive: true }))
                  ? "Deleted (not really)."
                  : "Kept.",
              )
            }
          >
            <Trash2 className="size-4" /> Delete…
          </Button>
          <span className="text-sm text-muted-foreground">{answer}</span>
        </div>
      </Example>
    </Section>
  );
}

function Saved() {
  const { saved, flash } = useSavedFlash();
  const [value, setValue] = useState("Studio Praha");
  return (
    <Section
      id="saved"
      title="SavedBadge, CopyField"
      intro="SavedBadge confirms an autosave next to the field. CopyField shows a value to copy (an invite or calendar link)."
    >
      <Example
        code={`const { saved, flash } = useSavedFlash();
<Field label="Business name" aside={<SavedBadge show={saved === "name"} />}>
  <Input onBlur={() => save().then(() => flash("name"))} />
</Field>`}
      >
        <div className="max-w-sm">
          <Field label="Business name" aside={<SavedBadge show={saved === "name"} />}>
            <Input value={value} onChange={(e) => setValue(e.target.value)} onBlur={() => flash("name")} />
          </Field>
          <p className="mt-1 text-xs text-muted-foreground">Leave the field to "save".</p>
        </div>
      </Example>
      <Example code={`<CopyField value="https://studio.example/p/calendar/abc.ics" label="Copy link" />`}>
        <CopyField value="https://studio.example/p/calendar/Xq8f-demo-token.ics" label="Copy link" className="max-w-lg" />
      </Example>
    </Section>
  );
}

function TableSection() {
  const rows = [
    { name: "Anna Malá", dog: "Rex", sessions: 8, paid: 3600 },
    { name: "Karel Veselý", dog: "Bára", sessions: 4, paid: 1800 },
    { name: "Lucie Horáková", dog: "Max", sessions: 12, paid: 5400 },
  ];
  return (
    <Section id="table" title="Table" intro="Rows of records. Right-align numbers.">
      <Example code={`<Table><TableHeader><TableRow><TableHead>Client</TableHead>…</TableRow></TableHeader><TableBody>…</TableBody></Table>`}>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Client</TableHead>
              <TableHead>Dog</TableHead>
              <TableHead className="text-right">Sessions</TableHead>
              <TableHead className="text-right">Paid</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((r) => (
              <TableRow key={r.name}>
                <TableCell className="font-medium">{r.name}</TableCell>
                <TableCell>{r.dog}</TableCell>
                <TableCell className="text-right">{r.sessions}</TableCell>
                <TableCell className="text-right">{formatMoney(r.paid, "CZK", "cs-CZ")}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Example>
    </Section>
  );
}

interface DemoClient {
  id: number;
  name: string;
  dog: string;
  city: string;
  course: string;
  sessions: number;
  paid: number;
  since: string;
  tags: string[];
}

/** 5000 made-up clients, the same every time. */
function demoClients(): DemoClient[] {
  const first = ["Anna", "Karel", "Lucie", "Petr", "Eva", "Jan", "Tereza", "Martin", "Hana", "Ondřej", "Žaneta", "Čeněk"];
  const last = ["Malá", "Veselý", "Horáková", "Novák", "Dvořáková", "Svoboda", "Černá", "Procházka", "Kučerová", "Šimek"];
  const dogs = ["Rex", "Bára", "Max", "Luna", "Ben", "Aida", "Ťapka", "Ronny", "Bella", "Čiko"];
  const cities = ["Praha", "Brno", "Ostrava", "Plzeň", "Olomouc"];
  const courses = ["Puppies", "Agility A", "Scent work", "Obedience", "Private"];
  const tags = ["family discount", "nervous dog", "newsletter", "second dog"];
  let seed = 7;
  const rnd = (n: number) => ((seed = (seed * 16807) % 2147483647), seed % n);
  return Array.from({ length: 5000 }, (_, i) => {
    const sessions = rnd(16);
    return {
      id: i + 1,
      name: `${first[rnd(first.length)]} ${last[rnd(last.length)]}`,
      dog: dogs[rnd(dogs.length)]!,
      city: cities[rnd(cities.length)]!,
      course: courses[rnd(courses.length)]!,
      sessions,
      paid: sessions * 450 - (rnd(4) === 0 ? 450 : 0),
      since: new Date(Date.UTC(2022, 0, 1) + rnd(1600) * 86_400_000).toISOString().slice(0, 10),
      tags: tags.filter(() => rnd(5) === 0),
    };
  });
}

function DataTableSection() {
  const [clients, setClients] = useState(demoClients);
  const [said, setSaid] = useState("Click a row, an action, or select some.");
  const columns: DataColumn<DemoClient>[] = [
    { id: "name", header: "Client", value: (c) => c.name, pin: "start", width: 180, cell: (c) => <span className="font-medium">{c.name}</span> },
    { id: "dog", header: "Dog", value: (c) => c.dog, width: 110 },
    { id: "city", header: "City", value: (c) => c.city, filter: "select", width: 120 },
    { id: "course", header: "Course", value: (c) => c.course, filter: "select", width: 140 },
    {
      id: "sessions",
      header: "Sessions",
      value: (c) => c.sessions,
      filter: "number",
      align: "end",
      width: 110,
      footer: (rows) => rows.reduce((s, c) => s + c.sessions, 0).toLocaleString("cs-CZ"),
    },
    {
      id: "paid",
      header: "Paid",
      value: (c) => c.paid,
      filter: "number",
      align: "end",
      width: 130,
      cell: (c) => <span className={c.paid < c.sessions * 450 ? "text-destructive" : undefined}>{formatMoney(c.paid, "CZK", "cs-CZ")}</span>,
      footer: (rows) =>
        formatMoney(
          rows.reduce((s, c) => s + c.paid, 0),
          "CZK",
          "cs-CZ",
        ),
    },
    {
      id: "since",
      header: "Client since",
      value: (c) => c.since,
      filter: "date",
      width: 130,
      cell: (c) => formatDate(c.since, { day: "numeric", month: "numeric", year: "numeric" }, "cs-CZ"),
    },
    {
      id: "tags",
      header: "Tags",
      value: (c) => c.tags,
      filter: "select",
      width: 220,
      cell: (c) =>
        c.tags.map((t) => (
          <Badge key={t} variant="secondary" className="mr-1">
            {t}
          </Badge>
        )),
    },
    { id: "id", header: "No.", value: (c) => c.id, align: "end", width: 80, hidden: true },
  ];
  return (
    <Section
      id="datatable"
      title="DataTable"
      intro="For long lists people work in: only the rows on screen are drawn. Sort (Shift+click for more columns), filter per column from its ▾ menu (text, values, number and date ranges), search, drag headers to reorder, drag their edges to resize, hide and pin columns, select rows for bulk actions, quick actions plus a menu per row, pin rows to the top, totals that stick to the bottom. The arrangement is remembered (stateKey); Columns → Reset view undoes it. Built on TanStack Table."
    >
      <Example
        code={`<DataTable data={clients} rowKey={(c) => c.id} stateKey="clients" locale="cs" height="32rem" pinnableRows
  columns={[
    { id: "name", header: "Client", value: (c) => c.name, pin: "start", width: 180 },
    { id: "city", header: "City", value: (c) => c.city, filter: "select" },
    { id: "paid", header: "Paid", value: (c) => c.paid, filter: "number", align: "end",
      cell: (c) => formatMoney(c.paid, "CZK"), footer: (rows) => formatMoney(sum(rows), "CZK") },
    { id: "since", header: "Client since", value: (c) => c.since, filter: "date" },
    { id: "id", header: "No.", value: (c) => c.id, hidden: true },
  ]}
  rowActions={[
    { id: "open", label: "Open", icon: <ExternalLink />, quick: true, onSelect: open },
    { id: "delete", label: "Delete", icon: <Trash2 />, destructive: true, onSelect: remove, disabled: (c) => c.paid > 0 },
  ]}
  bulkActions={[{ id: "email", label: "Email", onSelect: (rows) => email(rows) }]}
  onRowClick={open}
  labels={{ search: "Hledat", columns: "Sloupce", rows: (shown, total) => \`\${shown} z \${total}\` }} />`}
      >
        <div className="space-y-2">
          <DataTable
            aria-label="Clients"
            data={clients}
            rowKey={(c) => c.id}
            columns={columns}
            stateKey="demo-clients"
            locale="cs"
            height="32rem"
            pinnableRows
            onRowClick={(c) => setSaid(`Row clicked: ${c.name} (${c.dog})`)}
            rowActions={[
              { id: "open", label: "Open", icon: <ExternalLink className="h-4 w-4" />, quick: true, onSelect: (c) => setSaid(`Open ${c.name}`) },
              { id: "email", label: "Email", icon: <Mail className="h-4 w-4" />, quick: true, onSelect: (c) => setSaid(`Email ${c.name}`) },
              { id: "edit", label: "Edit", icon: <Pencil className="h-4 w-4" />, onSelect: (c) => setSaid(`Edit ${c.name}`) },
              {
                id: "delete",
                label: "Delete",
                icon: <Trash2 className="h-4 w-4" />,
                destructive: true,
                disabled: (c) => c.paid > 0,
                onSelect: (c) => {
                  setClients((all) => all.filter((x) => x.id !== c.id));
                  setSaid(`Deleted ${c.name}`);
                },
              },
            ]}
            bulkActions={[
              { id: "email", label: "Email", onSelect: (rows) => setSaid(`Email ${rows.length} clients`) },
              {
                id: "export",
                label: "Export CSV",
                onSelect: (rows) => downloadBlob(new Blob([rows.map((r) => `${r.name};${r.city};${r.paid}`).join("\n")], { type: "text/csv" }), "clients.csv"),
              },
            ]}
          />
          <p className="text-sm text-muted-foreground">{said}</p>
        </div>
      </Example>
    </Section>
  );
}

function Blocks() {
  const [blocks, setBlocks] = useState<EditorBlock[]>([
    { id: "1", type: "heading2", text: "Recall" },
    { id: "2", type: "paragraph", text: "Comes when called, first on a **long line**. See [[page:2]]." },
    { id: "3", type: "numbered", text: "Say the name once, happily." },
    { id: "4", type: "numbered", text: "Reward every return." },
    { id: "5", type: "toggle", text: "Common mistakes" },
    { id: "6", type: "bullet", text: "Calling the dog to end the fun.", indent: 1 },
    { id: "7", type: "todo", text: "Bring a 10 m line", checked: true },
    { id: "8", type: "callout", text: "Never punish a dog for coming to you.", icon: "💡" },
  ]);
  const [readOnly, setReadOnly] = useState(false);
  const [opened, setOpened] = useState<string>("");
  return (
    <Section
      id="blocks"
      title="BlockEditor"
      intro="A Notion-style editor for blocks (the pages module's editor): click to write, Enter for a new block, / for every kind of block, markdown shortcuts (# , - , 1. , [] , > , ``` , ---), [[ to link a page, Tab to nest, toggles that fold, drag the handle or Ctrl+Shift+↑/↓ to move, Ctrl+B/I/E. Controlled: the app saves the blocks."
    >
      <Example
        code={`<BlockEditor value={blocks} onChange={setBlocks}
  pages={[{ id: 2, title: "Loose-lead walking", icon: "🦮" }]} onOpenPage={(id) => navigate(id)}
  onCreatePage={(title) => createPage(title)}   // "New page" in the [[ and / menus
  parseText={textToBlocks}                       // pasted lines become blocks
  readOnly={!mayEdit} labels={{ placeholder: "Napište / pro příkazy" }} />`}
      >
        <div className="space-y-3">
          <label className="flex items-center gap-2 text-sm">
            <Checkbox checked={readOnly} onCheckedChange={(v) => setReadOnly(v === true)} /> Read-only
          </label>
          <BlockEditor
            value={blocks}
            onChange={setBlocks}
            readOnly={readOnly}
            pages={[{ id: 2, title: "Loose-lead walking", icon: "🦮" }]}
            onOpenPage={(id) => setOpened(`Open page ${id}`)}
          />
          {opened && <p className="text-sm text-muted-foreground">{opened}</p>}
          <details className="text-xs text-muted-foreground">
            <summary>The blocks (JSON)</summary>
            <pre className="mt-2 overflow-x-auto rounded bg-muted p-2">{JSON.stringify(blocks, null, 1)}</pre>
          </details>
        </div>
      </Example>
    </Section>
  );
}

function Log() {
  const lines: LogLine[] = [
    { id: 1, at: Date.now() - 60_000, text: "Rule “Email the office” ran for file 3", source: "rules" },
    { id: 2, at: Date.now() - 45_000, text: "Sent: Vítejte v Studio Praha → anna@example.com", source: "messaging" },
    { id: 3, at: Date.now() - 30_000, text: "550 5.1.1 mailbox unavailable (old.address@bounce.example)", source: "messaging", tone: "error" },
    { id: 4, at: Date.now() - 10_000, text: "Retrying in 5 minutes", source: "messaging", tone: "muted" },
  ];
  return (
    <Section id="log" title="LogView" intro="A scrolling log with a filter, follow mode and tones: for jobs, imports and admin diagnostics.">
      <Example code={`<LogView lines={lines} height="12rem" />`}>
        <LogView lines={lines} height="12rem" />
      </Example>
    </Section>
  );
}

// A browser click that becomes a request, an operation and its SQL, and a job it queued.
const TRACE: (WaterfallSpan & { detail?: string })[] = [
  { spanId: "1", name: "notes.create", service: "demo-web", startMs: 0, durationMs: 38.4 },
  { spanId: "2", parentSpanId: "1", name: "POST /m/notes/rpc/:op", service: "demo", startMs: 3.1, durationMs: 31.9, detail: "200" },
  { spanId: "3", parentSpanId: "2", name: "notes.create", service: "demo", startMs: 4.2, durationMs: 27.5 },
  { spanId: "4", parentSpanId: "3", name: "INSERT notes_note", service: "demo", startMs: 5.0, durationMs: 0.31 },
  { spanId: "5", parentSpanId: "3", name: "rules.catalog", service: "demo", startMs: 6.0, durationMs: 18.2, status: "error", detail: "timeout" },
  { spanId: "6", parentSpanId: "5", name: "SELECT rules_rule", service: "demo", startMs: 6.4, durationMs: 0.8 },
  { spanId: "7", parentSpanId: "3", name: "INSERT activity_event", service: "demo", startMs: 25.0, durationMs: 0.4 },
  { spanId: "8", parentSpanId: "3", name: "job search.reindex", service: "demo", startMs: 30.1, durationMs: 9.6 },
];

function Trace() {
  const [selected, setSelected] = useState<string>();
  const span = TRACE.find((s) => s.spanId === selected);
  return (
    <Section
      id="trace"
      title="TraceWaterfall"
      intro="A trace as a waterfall: spans under their parents on the trace's timeline, foldable, coloured by service, errors in red. Lantern's trace page; the telemetry module's data fits it as is."
    >
      <Example
        code={`<TraceWaterfall spans={spans} selectedId={selected} onSelect={(s) => setSelected(s.spanId)} detail={(s) => s.detail} />
// spans: { spanId, parentSpanId?, name, service?, startMs, durationMs, status?: "ok" | "error" | "unset" }[]
// waterfallRows(spans) gives the rows (depth, offset, width) for a view of your own; formatDuration(ms) the labels.`}
      >
        <TraceWaterfall spans={TRACE} selectedId={selected} onSelect={(s) => setSelected(s.spanId)} detail={(s) => s.detail} />
        <p className="mt-2 text-sm text-muted-foreground">{span ? `Picked: ${span.service} · ${span.name}` : "Pick a span."}</p>
      </Example>
    </Section>
  );
}

// Requests per 5 minutes over two hours, with a burst of errors an hour ago (made up, but the same every render).
const STEP = 5 * 60_000;
const CHART_START = Math.floor(Date.now() / STEP) * STEP - 23 * STEP;
const REQUESTS = [42, 38, 51, 47, 60, 58, 72, 90, 85, 77, 64, 70, 66, 81, 95, 102, 98, 88, 79, 83, 91, 97, 110, 104];
const FAILED = [0, 0, 1, 0, 0, 0, 2, 9, 14, 6, 1, 0, 0, 0, 1, 0, 0, 0, 0, 2, 0, 0, 1, 0];

function Charts() {
  const [picked, setPicked] = useState<number>();
  const buckets = REQUESTS.map((n, i) => ({ start: CHART_START + i * STEP, values: { ok: n - FAILED[i]!, errors: FAILED[i]! } }));
  return (
    <Section
      id="charts"
      title="TimeSeriesChart, Sparkline"
      intro="Counts over time as stacked columns (Lantern's search histogram), and a small trend for a table row or a tile. Colours are chart tokens: --chart-1 for a series, --chart-critical for errors, checked for colour blindness and contrast in light and dark."
    >
      <Example
        code={`<TimeSeriesChart
  aria-label="Requests over time"
  series={[{ key: "ok", label: "OK", color: "var(--chart-1)" }, { key: "errors", label: "Errors", color: "var(--chart-critical)" }]}
  buckets={[{ start: 1797512400000, values: { ok: 42, errors: 0 } }, …]}  // start in ms, stacked bottom-up in series order
  stepMs={5 * 60_000}
  onSelect={(bucket) => zoomInto(bucket.start, bucket.start + stepMs)}
  stale={isRefetching}                                                   // dims instead of flashing empty
/>`}
      >
        <TimeSeriesChart
          aria-label="Requests over time"
          series={[
            { key: "ok", label: "OK", color: "var(--chart-1)" },
            { key: "errors", label: "Errors", color: "var(--chart-critical)" },
          ]}
          buckets={buckets}
          stepMs={STEP}
          onSelect={(bucket) => setPicked(bucket.start)}
        />
        <p className="mt-2 text-sm text-muted-foreground">
          {picked
            ? `Picked the column from ${new Date(picked).toLocaleTimeString()}.`
            : "Hover a column, or focus the chart and use the arrow keys; click to pick."}
        </p>
      </Example>
      <Example code={`<Sparkline values={requests} label="Requests over the last 2 hours" titleOf={(n, i) => \`\${n} at \${timeOf(i)}\`} />`}>
        <div className="flex items-center gap-3 text-sm">
          <Sparkline
            values={REQUESTS}
            label="Requests over the last 2 hours"
            titleOf={(n, i) => `${n} at ${new Date(CHART_START + i * STEP).toLocaleTimeString()}`}
          />
          <span className="tabular-nums">{REQUESTS.reduce((a, b) => a + b, 0).toLocaleString()} requests</span>
        </div>
      </Example>
    </Section>
  );
}

function ServiceMapSection() {
  const [picked, setPicked] = useState<string>();
  return (
    <Section
      id="servicemap"
      title="ServiceMap"
      intro="Who calls whom: services in columns by call depth, calls as arrows with their count and failures (in the critical colour), what sends no spans of its own (a database, an API) grey. Labels only where they fit; every arrow has a hover title, and the table has all of them. Lantern's map page."
    >
      <Example
        code={`<ServiceMap
  nodes={[{ name: "demo", requests: 1597, errors: 1, p95Ms: 5.3 }, { name: "sqlite", external: true }, …]}
  edges={[{ from: "demo-web", to: "demo", calls: 238, errors: 5, p95Ms: 31 }, …]}
  onSelect={(name) => openSearch(name)}
/>`}
      >
        <ServiceMap
          nodes={[
            { name: "shop-web", requests: 262, errors: 20, p95Ms: 43.1 },
            { name: "shop", requests: 1597, errors: 1, p95Ms: 5.3 },
            { name: "payments", requests: 40, errors: 0, p95Ms: 120 },
            { name: "sqlite", external: true },
            { name: "api.stripe.com:443", external: true },
          ]}
          edges={[
            { from: "shop-web", to: "shop", calls: 238, errors: 5, p95Ms: 31 },
            { from: "shop", to: "payments", calls: 40, p95Ms: 130 },
            { from: "shop", to: "sqlite", calls: 10304, p95Ms: 0.1 },
            { from: "payments", to: "api.stripe.com:443", calls: 40, errors: 2, p95Ms: 110 },
          ]}
          selected={picked}
          onSelect={setPicked}
        />
        <p className="mt-2 text-sm text-muted-foreground">{picked ? `Picked ${picked}.` : "Pick a service (click, or Tab and Enter)."}</p>
      </Example>
    </Section>
  );
}

function Embed() {
  return (
    <Section
      id="embed"
      title="EmbedFrame"
      intro="Another app's page in an iframe, with its address, reload and open-in-tab (for pages that refuse to be framed)."
    >
      <Example code={`<EmbedFrame src="/modules" title="Modules" height="16rem" />`}>
        <EmbedFrame src="/modules" title="The demo's module docs" height="16rem" />
      </Example>
    </Section>
  );
}

function Formatting() {
  return (
    <Section
      id="format"
      title="Formatting helpers"
      intro="Small helpers from @hakeee/ui: dates as ISO strings, accent-free search (fold, matchesSearch), downloads (downloadBlob, downloadBase64). For translated apps, @hakeee/i18n has formatDate, formatNumber and formatMoney per language."
    >
      <Example code={`formatMoney(1234.5, "CZK", "cs-CZ")  formatHours(1.5)  formatDate(todayIso())  addDays(todayIso(), 7)`}>
        <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1 text-sm">
          <dt className="font-mono">formatMoney(1234.5, "CZK", "cs-CZ")</dt>
          <dd>{formatMoney(1234.5, "CZK", "cs-CZ")}</dd>
          <dt className="font-mono">formatMoney(1234.5, "EUR", "en-IE")</dt>
          <dd>{formatMoney(1234.5, "EUR", "en-IE")}</dd>
          <dt className="font-mono">formatHours(1.5)</dt>
          <dd>{formatHours(1.5)}</dd>
          <dt className="font-mono">formatDate(todayIso())</dt>
          <dd>{formatDate(todayIso())}</dd>
          <dt className="font-mono">matchesSearch("sarka dvor", "Šárka Dvořáková")</dt>
          <dd>{String(matchesSearch("sarka dvor", "Šárka Dvořáková"))}</dd>
          <dt className="font-mono">downloadBlob(blob, "hello.txt")</dt>
          <dd>
            <Button size="sm" variant="secondary" onClick={() => downloadBlob(new Blob(["Hello from the demo\n"], { type: "text/plain" }), "hello.txt")}>
              Download hello.txt
            </Button>
          </dd>
          <dt className="font-mono">addDays(todayIso(), 7)</dt>
          <dd className="flex items-center gap-1">
            <CalendarDays className="size-4" /> {addDays(todayIso(), 7)}
          </dd>
        </dl>
      </Example>
    </Section>
  );
}
