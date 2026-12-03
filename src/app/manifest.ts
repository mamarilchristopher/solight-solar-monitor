import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "SoLight Solar Monitor",
    short_name: "SoLight Solar",
    description: "Live solar output, savings and alerts for SoLight Solar PH systems.",
    start_url: "/",
    display: "standalone",
    background_color: "#f5f6f8",
    theme_color: "#123f8c",
    icons: [{ src: "/icon.svg", sizes: "any", type: "image/svg+xml" }],
  };
}
