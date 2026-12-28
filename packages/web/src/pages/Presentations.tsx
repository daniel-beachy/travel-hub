import { Link } from "react-router";
import type { TripPresentations } from "../api.ts";
import { PresentationList } from "../components/PresentationList.tsx";
import { Card, Empty, ErrorNote, Loading, PageHeader } from "../components/Shell.tsx";
import { useGet } from "../lib/hooks.ts";

/** Every presentation the planning sessions have made, by trip, newest first. */
export function Presentations() {
  const { data, error, isLoading } = useGet<{ trips: TripPresentations[] }>("/api/presentations");
  if (error) return <ErrorNote error={error} />;
  if (isLoading || !data) return <Loading />;
  return (
    <>
      <PageHeader title="Presentations" sub="Pages Claude made to compare a trip's options, newest first." />
      {data.trips.length === 0 ? (
        <Card>
          <Empty>No presentations yet. Ask Claude in your travel folder to present a trip's options; what it saves in the trip's folder shows up here.</Empty>
        </Card>
      ) : (
        <div className="grid gap-4">
          {data.trips.map(({ trip, presentations }) => (
            <Card
              key={trip.id}
              title={
                <Link className="tap hover:text-accent hover:underline" to={`/trips/${encodeURIComponent(trip.slug)}?tab=plan`}>
                  {trip.name}
                </Link>
              }
              action={<span className="chip">{trip.status}</span>}
            >
              <PresentationList slug={trip.slug} items={presentations} />
            </Card>
          ))}
        </div>
      )}
    </>
  );
}
