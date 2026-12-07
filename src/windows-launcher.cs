// Built locally with the Windows .NET Framework compiler. No shell or tokens.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Text;
using System.IO;
using System.Threading.Tasks;

internal static class SwitchboardLauncher
{
    private const string NodePath = __NODE_PATH__;
    private const string BridgePath = __BRIDGE_PATH__;
    private const string StorageRoot = __STORAGE_ROOT__;

    private static void Pump(Stream source, Stream destination)
    {
        byte[] buffer = new byte[16384];
        int count;
        while ((count = source.Read(buffer, 0, buffer.Length)) > 0)
        {
            destination.Write(buffer, 0, count);
            // StandardInput.BaseStream buffers small writes. JSON-RPC must be
            // delivered immediately while the IDE keeps its stdin pipe open.
            destination.Flush();
        }
    }

    // Windows CRT argv quoting: backslashes are doubled before a quote and
    // before the closing quote. Metacharacters have no shell to interpret them.
    private static string Quote(string value)
    {
        StringBuilder result = new StringBuilder("\"");
        int slashes = 0;
        foreach (char character in value)
        {
            if (character == '\\') { slashes++; continue; }
            if (character == '"')
            {
                result.Append('\\', slashes * 2 + 1);
                result.Append('"');
            }
            else
            {
                result.Append('\\', slashes);
                result.Append(character);
            }
            slashes = 0;
        }
        result.Append('\\', slashes * 2);
        result.Append('"');
        return result.ToString();
    }

    private static int Main(string[] args)
    {
        try
        {
            List<string> arguments = new List<string>();
            arguments.Add(Quote(BridgePath));
            arguments.Add(Quote(StorageRoot));
            foreach (string argument in args) arguments.Add(Quote(argument));
            ProcessStartInfo start = new ProcessStartInfo();
            start.FileName = NodePath;
            start.Arguments = String.Join(" ", arguments.ToArray());
            start.UseShellExecute = false;
            start.CreateNoWindow = true;
            start.RedirectStandardInput = true;
            start.RedirectStandardOutput = true;
            start.RedirectStandardError = true;
            start.EnvironmentVariables["ELECTRON_RUN_AS_NODE"] = "1";
            using (Process child = Process.Start(start))
            {
                if (child == null) return 1;
                // Explicit pipes avoid inheriting unintended handles. Copy raw
                // bytes; do not decode, inspect or persist protocol contents.
                // All three pumps block on I/O. Dedicated threads avoid waiting
                // for ThreadPool worker injection during IDE initialization.
                Task.Factory.StartNew(delegate {
                    try { Pump(Console.OpenStandardInput(), child.StandardInput.BaseStream); }
                    catch { }
                    finally { try { child.StandardInput.Close(); } catch { } }
                }, TaskCreationOptions.LongRunning);
                Task output = Task.Factory.StartNew(delegate {
                    Pump(child.StandardOutput.BaseStream, Console.OpenStandardOutput());
                }, TaskCreationOptions.LongRunning);
                Task error = Task.Factory.StartNew(delegate {
                    Pump(child.StandardError.BaseStream, Console.OpenStandardError());
                }, TaskCreationOptions.LongRunning);
                child.WaitForExit();
                Task.WaitAll(output, error);
                return child.ExitCode;
            }
        }
        catch
        {
            Console.Error.WriteLine("Codex Switchboard launcher failed. Run Show Diagnostics.");
            return 1;
        }
    }
}
