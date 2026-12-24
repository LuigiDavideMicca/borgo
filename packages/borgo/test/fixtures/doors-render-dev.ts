// As doors-render.ts, under borgo dev: for test/authz-doors-dev.test.ts.
// The render service of the app in the working directory, alone, as borgo
// export starts it: for test/authz-doors.test.ts, which asks it everything a
// front would pass on. It says where it listens and under which key, once.
import { freePorts, frontTopology, renderEnv } from "../../src/util";

const [apiPort, frontPort, renderPort] = await freePorts(3);
process.env.API_PORT = String(apiPort);
process.env.PORT = String(frontPort);
process.env.BORGO_RENDER_PORT = String(renderPort);
process.env.BORGO_HOST = "127.0.0.1";
process.env.BORGO_RELOAD = "1";
process.env.BORGO_DEV = "1";
delete process.env.API_URL;
const topology = frontTopology(process.env);
Object.assign(process.env, renderEnv(topology));
const { serve } = await import("../../src/server");
await serve({ dev: true, quiet: true });
console.log(`DOORS-READY ${JSON.stringify({ port: topology.renderPort, key: topology.key })}`);
