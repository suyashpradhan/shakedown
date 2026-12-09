// The package people install (ADR 0073). It holds no logic: everything public
// in @shakedownhq/core, re-exported, so the code keeps its package boundaries
// and users import from one name.
export * from "@shakedownhq/core";
