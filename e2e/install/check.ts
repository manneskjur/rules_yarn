// A root file importing workspace lib through the root's workspace dependency,
// type-checked with lib's own files (tsconfig.json): each file must be seen
// once, at its path in the project.
import {x} from "lib/x";

export const y: number = x + 1;
