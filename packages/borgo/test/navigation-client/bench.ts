// The pages the first drawing is timed on (e2e/navigation-client.e2e.ts, BORGO_NAVIGATION_BENCH): a list of rows here,
// and whatever a folder of captured pages holds.
import * as React from "react";
type By = { documentOf: (element: unknown) => Promise<Response>; answerOf: (element: unknown, more?: object) => Response; wholeDocument: (html: string, records: unknown[] | null, start?: string) => Response };
export const bench = {
  templates: {} as Record<string, unknown>,
  page(_as: "doc" | "nav", _name: string, _by: By): Promise<Response> | Response {
    return new Response(String(React.version), { status: 404 });
  },
};
