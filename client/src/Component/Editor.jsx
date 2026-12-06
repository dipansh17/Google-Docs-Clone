import React, { useEffect, useRef, useState } from "react";
import Quill from "quill";
import "quill/dist/quill.snow.css";
import {
  Box,
  Button,
  IconButton,
  Snackbar,
  Tooltip,
} from "@mui/material";
import { useParams } from "react-router-dom";
import jsPDF from "jspdf";
import {
  Description as DescriptionIcon,
  Download as DownloadIcon,
  DarkMode as DarkModeIcon,
  LightMode as LightModeIcon,
  PeopleOutline as PeopleIcon,
  Share as ShareIcon,
} from "@mui/icons-material";
import "./dark-mode.css";

const TOOLBAR_OPTIONS = [
  ["bold", "italic", "underline", "strike"],
  ["blockquote", "code-block"],
  [{ header: 1 }, { header: 2 }],
  [{ list: "ordered" }, { list: "bullet" }],
  [{ script: "sub" }, { script: "super" }],
  [{ indent: "-1" }, { indent: "+1" }],
  [{ direction: "rtl" }],
  [{ size: ["small", false, "large", "huge"] }],
  ["link", "image", "video", "formula"],
  [{ header: [1, 2, 3, 4, 5, 6, false] }],
  [{ color: [] }, { background: [] }],
  [{ font: [] }],
  [{ align: [] }],
  ["clean"],
];

const getSocketUrl = (documentId) => {
  const serverUrl = new URL(
    process.env.REACT_APP_SERVER_URL || window.location.origin
  );
  serverUrl.protocol = serverUrl.protocol === "https:" ? "wss:" : "ws:";
  serverUrl.pathname = `/ws/${encodeURIComponent(documentId)}`;
  serverUrl.search = "";
  serverUrl.hash = "";
  return serverUrl.toString();
};

const getInitialDarkMode = () => {
  const savedTheme = window.localStorage.getItem("theme");
  if (savedTheme === "dark") return true;
  if (savedTheme === "light") return false;
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? false;
};

const Editor = () => {
  const [isDarkMode, setIsDarkMode] = useState(getInitialDarkMode);
  const [socket, setSocket] = useState(null);
  const [quill, setQuill] = useState(null);
  const [docTitle, setDocTitle] = useState("Untitled document");
  const [saveStatus, setSaveStatus] = useState("Connecting...");
  const [activeUsers, setActiveUsers] = useState(1);
  const [snackbarOpen, setSnackbarOpen] = useState(false);

  const isDirtyRef = useRef(false);
  const { id } = useParams();

  useEffect(() => {
    const theme = isDarkMode ? "dark" : "light";
    document.body.classList.toggle("dark-mode", isDarkMode);
    document.documentElement.dataset.theme = theme;
    document.documentElement.style.colorScheme = theme;
    window.localStorage.setItem("theme", theme);

    const themeColor = document.querySelector('meta[name="theme-color"]');
    if (themeColor) themeColor.setAttribute("content", isDarkMode ? "#202124" : "#ffffff");

    return () => {
      document.body.classList.remove("dark-mode");
      delete document.documentElement.dataset.theme;
      document.documentElement.style.removeProperty("color-scheme");
    };
  }, [isDarkMode]);

  useEffect(() => {
    const wrapper = document.getElementById("container");
    if (!wrapper) return;
    wrapper.innerHTML = "";
    const editorEl = document.createElement("div");
    wrapper.append(editorEl);

    const quillServer = new Quill(editorEl, {
      theme: "snow",
      modules: { toolbar: TOOLBAR_OPTIONS },
      placeholder: "Start typing your document...",
    });
    quillServer.disable();
    quillServer.setText("Loading document...");
    setQuill(quillServer);

    return () => {
      wrapper.innerHTML = "";
    };
  }, []);

  useEffect(() => {
    if (!quill || !id) return;

    let reconnectTimer;
    let socketServer;
    let disposed = false;

    const connect = () => {
      const connection = new WebSocket(getSocketUrl(id));
      socketServer = connection;
      setSocket(connection);

      connection.addEventListener("open", () => {
        setSaveStatus("Connecting...");
      });

      connection.addEventListener("message", (event) => {
        let message;
        try {
          message = JSON.parse(event.data);
        } catch (error) {
          console.error("Invalid message from collaboration server:", error);
          return;
        }

        switch (message.type) {
          case "load-document":
            quill.setContents(message.data || { ops: [] });
            quill.enable();
            isDirtyRef.current = false;
            setSaveStatus("Saved");
            break;
          case "receive-changes":
            quill.updateContents(message.delta);
            break;
          case "document-saved":
            if (!isDirtyRef.current) setSaveStatus("Saved");
            break;
          case "room-users":
            setActiveUsers(message.count);
            break;
          case "error":
            console.error("Collaboration server error:", message.message);
            break;
          default:
            console.error("Unknown collaboration message:", message.type);
        }
      });

      connection.addEventListener("close", () => {
        quill.disable();
        setSocket((currentSocket) =>
          currentSocket === connection ? null : currentSocket
        );
        if (!disposed) {
          setSaveStatus("Disconnected");
          reconnectTimer = setTimeout(connect, 1000);
        }
      });

      connection.addEventListener("error", () => {
        connection.close();
      });
    };

    connect();

    return () => {
      disposed = true;
      clearTimeout(reconnectTimer);
      socketServer?.close();
    };
  }, [quill, id]);

  useEffect(() => {
    if (!socket || !quill) return;

    const handleChange = (delta, _oldData, source) => {
      if (source !== "user") return;
      if (socket.readyState !== WebSocket.OPEN) {
        setSaveStatus("Disconnected");
        return;
      }

      isDirtyRef.current = true;
      setSaveStatus("Saving...");
      socket.send(JSON.stringify({ type: "send-changes", delta }));
    };

    quill.on("text-change", handleChange);
    return () => {
      quill.off("text-change", handleChange);
    };
  }, [quill, socket]);

  useEffect(() => {
    if (!socket || !quill) return;

    const interval = setInterval(() => {
      if (isDirtyRef.current && socket.readyState === WebSocket.OPEN) {
        socket.send(
          JSON.stringify({ type: "save-document", data: quill.getContents() })
        );
        isDirtyRef.current = false;
      }
    }, 1500);

    return () => {
      clearInterval(interval);
    };
  }, [socket, quill]);

  const handleDownload = () => {
    if (!quill) return;
    const text = quill.getText();
    const doc = new jsPDF({ unit: "pt", format: "a4" });
    const pageWidth = doc.internal.pageSize.getWidth();
    const pageHeight = doc.internal.pageSize.getHeight();
    const margin = 48;
    const maxWidth = pageWidth - margin * 2;
    const lineHeight = 16;

    doc.setFontSize(12);
    const lines = doc.splitTextToSize(text, maxWidth);
    let y = margin;

    lines.forEach((line) => {
      if (y + lineHeight > pageHeight - margin) {
        doc.addPage();
        y = margin;
      }
      doc.text(line, margin, y);
      y += lineHeight;
    });

    const safeTitle = (docTitle || "document").trim().replace(/[^\w-]+/g, "_");
    doc.save(`${safeTitle}.pdf`);
  };

  const handleShare = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setSnackbarOpen(true);
    } catch {
      setSnackbarOpen(true);
    }
  };

  const dotClass =
    saveStatus === "Saving..." || saveStatus === "Connecting..."
      ? "status-dot saving"
      : saveStatus === "Disconnected"
      ? "status-dot disconnected"
      : "status-dot";

  return (
    <Box className="editor-shell">
      <header className="editor-header">
        <div className="editor-header-left">
          <DescriptionIcon sx={{ color: "var(--accent)", fontSize: 22 }} />
          <input
            className="doc-title-input"
            value={docTitle}
            onChange={(e) => setDocTitle(e.target.value)}
            aria-label="Document title"
          />
          <span className="status-indicator" role="status" aria-live="polite">
            <span className={dotClass} aria-hidden="true" />
            {saveStatus}
          </span>
        </div>

        <div className="editor-header-right">
          <Tooltip title={`${activeUsers} active editor(s) in this document`}>
            <span className="collab-count" aria-label={`${activeUsers} active editors`}>
              <PeopleIcon sx={{ fontSize: 15 }} />
              {activeUsers}
            </span>
          </Tooltip>

          <Button
            size="small"
            variant="outlined"
            startIcon={<ShareIcon sx={{ fontSize: 16 }} />}
            onClick={handleShare}
            sx={{
              textTransform: "none",
              borderRadius: "6px",
              borderColor: "var(--border-hairline)",
              color: "var(--text-primary)",
              "&:hover": {
                borderColor: "var(--text-secondary)",
                backgroundColor: "transparent",
              },
            }}
          >
            Share
          </Button>

          <Button
            size="small"
            variant="contained"
            disableElevation
            startIcon={<DownloadIcon sx={{ fontSize: 16 }} />}
            onClick={handleDownload}
            sx={{
              textTransform: "none",
              borderRadius: "6px",
              bgcolor: "var(--accent)",
              "&:hover": { bgcolor: "var(--accent-hover)" },
            }}
          >
            Export PDF
          </Button>

          <Tooltip title={isDarkMode ? "Switch to Light Mode" : "Switch to Dark Mode"}>
            <IconButton
              size="small"
              onClick={() => setIsDarkMode((prev) => !prev)}
              sx={{ color: "var(--text-secondary)" }}
              aria-label="Toggle dark mode"
              aria-pressed={isDarkMode}
            >
              {isDarkMode ? <LightModeIcon fontSize="small" /> : <DarkModeIcon fontSize="small" />}
            </IconButton>
          </Tooltip>
        </div>
      </header>

      <main className="editor-workspace">
        <Box className="container" id="container" />
      </main>

      <Snackbar
        open={snackbarOpen}
        autoHideDuration={2500}
        onClose={() => setSnackbarOpen(false)}
        message="Document link copied to clipboard"
        anchorOrigin={{ vertical: "bottom", horizontal: "center" }}
      />
    </Box>
  );
};

export default Editor;
