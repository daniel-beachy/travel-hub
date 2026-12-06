import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Navigate, Route, Routes } from "react-router";
import { Shell } from "./components/Shell.tsx";
import { Alerts } from "./pages/Alerts.tsx";
import { Setup } from "./pages/Setup.tsx";
import { Trip } from "./pages/Trip.tsx";
import { Trips } from "./pages/Trips.tsx";
import { WatchPage } from "./pages/Watch.tsx";
import { Watches } from "./pages/Watches.tsx";
import "./index.css";

const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 15_000 } } });

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={client}>
      <BrowserRouter basename={import.meta.env.BASE_URL.replace(/\/$/, "")}>
        <Shell>
          <Routes>
            <Route path="/" element={<Trips />} />
            <Route path="/trips/:id" element={<Trip />} />
            <Route path="/watches" element={<Watches />} />
            <Route path="/watches/:id" element={<WatchPage />} />
            <Route path="/alerts" element={<Alerts />} />
            <Route path="/setup" element={<Setup />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </Shell>
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
);
