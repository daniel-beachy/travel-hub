import { Card, PageHeader } from "../components/Shell.tsx";
import { People, Row } from "../pages/Setup.tsx";

/** The Setup page of the public demo: what each part does in the real hub, and that none of it runs here. */
export function DemoSetup() {
  return (
    <>
      <PageHeader title="Setup" sub="What a hub on your own Mac runs by itself. None of it runs in this demo." />
      <Card>
        <Row label="Schedule" ok={null}>
          Every half hour the Mac looks for prices that are due. Flights are rechecked every 6 hours and hotels every 12, or as often as a trip asks.
        </Row>
        <Row label="Price tools" ok={null}>
          Two free, unofficial tools read Google Flights and Google Hotels. Here a small made-up Google wrote eight weeks of prices ahead of time.
        </Row>
        <Row label="Phone alerts" ok={null}>
          New lows, targets and deals go to your phone through the free ntfy app. The Alerts page shows what would have been sent.
        </Row>
        <Row label="The team" ok={null}>
          Scheduled Claude runs work each trip: they compare hotels, watch deadlines, ask questions and keep the brief. Here no agent runs: their words were written ahead of time, around the prices the hub worked out.
        </Row>
        <Row label="Early wake-ups" ok={null}>
          If you turn them on, a price that hits its target starts a run at once instead of the next morning.
        </Row>
        <Row label="Who's traveling" ok={null}>
          The names the team plans for. The desk and trip pages offer them when you answer a question or leave a note. Try changing them.
          <People />
        </Row>
        <Row label="Packing lists" ok={null}>
          Two Markdown files in your trips folder, one with what you pack and one with the gear you own, become a list for each trip. The hub reads them and never changes them. It looks up the weather on Open-Meteo; here the weather is made up.
        </Row>
        <Row label="Data" ok={null}>
          The real hub keeps everything in one database file on your Mac. This demo keeps it in the open tab, and a reload puts it all back.
        </Row>
      </Card>
    </>
  );
}
