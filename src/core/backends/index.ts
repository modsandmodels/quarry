import type { Backend } from "../types.ts";
import { audiocpp } from "./audiocpp.ts";
import { basalt } from "./basalt.ts";
import { llamacpp } from "./llamacpp.ts";
import { sdcpp } from "./sdcpp.ts";
import { strata } from "./strata.ts";

/** Add a built-in backend here. */
export const builtin: Backend[] = [llamacpp, basalt, strata, sdcpp, audiocpp];
