import packageJson from "../package.json" with { type: "json" };
import { major } from "semver";

export const CLIENT_VERSION = packageJson.version;
export const DEFAULT_RELAYER_VERSION_RANGE = `>=${major(CLIENT_VERSION)}.0.0 <${major(CLIENT_VERSION) + 1}.0.0`;
