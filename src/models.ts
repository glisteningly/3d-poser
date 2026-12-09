// Shared by the application and development server to keep model paths in sync.
export const builtinModels = {
  low: { file: "Rina_V2_low.glb", size: "10 MB", version: "V2" },
  high: { file: "Rina_V2.glb", size: "213.9 MB", version: "V2" },
} as const;
export type BuiltinModel = keyof typeof builtinModels;
