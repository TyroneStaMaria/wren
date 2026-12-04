import { useState, useEffect, useCallback } from "react";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  getConnectorStatus,
  getConnectorToken,
  startConnectorServer,
  stopConnectorServer,
  updateSetting,
  type ConnectorStatus,
} from "@/services/tauri/commands";
import { toast } from "@/stores/toastStore";

export function ConnectorSection() {
  const [status, setStatus] = useState<ConnectorStatus | null>(null);
  const [port, setPort] = useState("1289");
  const [loading, setLoading] = useState(false);
  const portNumber = Number(port);
  const validPort = Number.isInteger(portNumber) && portNumber >= 1 && portNumber <= 65535;

  const refreshStatus = useCallback(async () => {
    try {
      const s = await getConnectorStatus();
      setStatus(s);
      if (s.port) setPort(String(s.port));
    } catch (e) {
      console.error("Failed to get connector status:", e);
    }
  }, []);

  useEffect(() => {
    refreshStatus();
  }, [refreshStatus]);

  const handleToggle = async (checked: boolean | "indeterminate") => {
    if (checked === "indeterminate") return;
    setLoading(true);
    try {
      if (checked) {
        await updateSetting("connector_port", port);
        await startConnectorServer();
        toast.success(`Connector server started on port ${port}`);
      } else {
        await stopConnectorServer();
        toast.success("Connector server stopped");
      }
      await refreshStatus();
    } catch (e) {
      toast.error(`${e}`);
    } finally {
      setLoading(false);
    }
  };

  const copyToken = async () => {
    try {
      await writeText(await getConnectorToken());
      toast.success("Connector token copied.");
    } catch {
      toast.error("Could not copy the connector token.");
    }
  };

  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <p className="text-sm text-muted-foreground">
          Save references from Chrome to your Wren library.
        </p>
      </div>

      {/* Enable/Disable */}
      <div className="flex items-center gap-3">
        <Checkbox
          id="connector-enabled"
          checked={status?.running ?? false}
          onCheckedChange={handleToggle}
          disabled={loading || (!status?.running && !validPort)}
        />
        <div className="space-y-0.5">
          <Label htmlFor="connector-enabled">Enable Connector Server</Label>
          <p className="text-xs text-muted-foreground">
            Lets the Chrome extension connect to Wren on this computer.
          </p>
        </div>
      </div>

      {/* Port */}
      <div className="space-y-2">
        <Label htmlFor="connector-port">Port</Label>
        <div className="flex items-center gap-2">
          <Input
            id="connector-port"
            type="number"
            min={1}
            max={65535}
            value={port}
            onChange={(e) => setPort(e.target.value)}
            disabled={status?.running ?? false}
            className="w-32"
          />
          {status?.running && (
            <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <span className="h-2 w-2 rounded-full bg-green-500" />
              Listening on port {status.port}
            </span>
          )}
        </div>
        <p className="text-xs text-muted-foreground">
          {validPort ? "Stop the connector to change the port." : "Enter a port from 1 to 65535."}
        </p>
      </div>

      {status?.running && (
        <div className="space-y-2">
          <Button type="button" variant="outline" size="sm" onClick={copyToken} disabled={loading}>
            Copy connector token
          </Button>
          <p className="text-xs text-muted-foreground">
            Paste this token into the Wren Connector settings in Chrome.
          </p>
        </div>
      )}
    </div>
  );
}
