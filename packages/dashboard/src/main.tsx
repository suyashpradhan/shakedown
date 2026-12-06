import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { makeQueryClient, makeRouter } from "./router.js";
import { readSource, SourceContext } from "./source.js";
import "./styles.css";

const root = document.getElementById("root");
if (!root) throw new Error("index.html has no #root");

// `shakedown view`'s API, or the share bundle the page names (ADR 0059).
const source = readSource(document);

createRoot(root).render(
  <StrictMode>
    <SourceContext.Provider value={source}>
      <QueryClientProvider client={makeQueryClient()}>
        <RouterProvider
          router={makeRouter(undefined, source.kind === "share" ? source.basepath : undefined)}
        />
      </QueryClientProvider>
    </SourceContext.Provider>
  </StrictMode>,
);
