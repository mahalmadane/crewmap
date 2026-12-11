import { createRoot } from "react-dom/client";
import App from "./App.jsx";
import "@fontsource/jetbrains-mono/400.css";
import "@fontsource/jetbrains-mono/500.css";
import "@fontsource/jetbrains-mono/700.css";
import "@fontsource/jetbrains-mono/800.css";
import "@xyflow/react/dist/style.css";
import "./styles.css";

createRoot(document.getElementById("root")).render(<App />);
