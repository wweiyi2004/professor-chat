using System.Diagnostics;
using System.Text.Json;
using System.Text.Json.Serialization;
using Android.Util;

namespace ProfessorChatBenchmarkMaui;

[JsonSourceGenerationOptions(JsonSerializerDefaults.Web)]
[JsonSerializable(typeof(SeedInput))]
[JsonSerializable(typeof(HistoryRow))]
[JsonSerializable(typeof(List<HistoryRow>))]
[JsonSerializable(typeof(ReplayInput))]
internal sealed partial class BenchmarkJsonContext : JsonSerializerContext;

public sealed class BenchmarkBridge(HybridWebView view)
{
    public async Task<string> SeedAndRead(string json)
    {
        var sw = Stopwatch.StartNew();
        var result = await Task.Run(() =>
        {
            var input = JsonSerializer.Deserialize(json, BenchmarkJsonContext.Default.SeedInput)
                ?? throw new ArgumentException("Invalid seed input");
            var rows = HistoryStore.SeedAndRead(input);
            return JsonSerializer.Serialize(rows, BenchmarkJsonContext.Default.ListHistoryRow);
        });
        Log.Info("ProfessorChatBench", $"SeedAndRead ms={sw.ElapsedMilliseconds}");
        return result;
    }

    public bool StartReplay(string json)
    {
        var input = JsonSerializer.Deserialize(json, BenchmarkJsonContext.Default.ReplayInput)
            ?? throw new ArgumentException("Invalid replay input");
        if (input.IntervalMs != 50 || input.Frames.Length > 77)
        {
            throw new ArgumentException("Invalid benchmark replay");
        }
        Log.Info("ProfessorChatBench", $"StartReplay run={input.RunId} frames={input.Frames.Length}");
        _ = ReplayAsync(input);
        return true;
    }

    private async Task ReplayAsync(ReplayInput input)
    {
        try
        {
            var clock = Stopwatch.StartNew();
            for (var seq = 0; seq < input.Frames.Length; seq++)
            {
                var delay = TimeSpan.FromMilliseconds((seq + 1) * input.IntervalMs) - clock.Elapsed;
                if (delay > TimeSpan.Zero)
                {
                    await Task.Delay(delay);
                }
                var wire = JsonSerializer.Serialize(input.Frames[seq]);
                var script = $"window.professorChatBenchmark?.emit({input.RunId}, {seq}, {wire})";
                await MainThread.InvokeOnMainThreadAsync(() => view.EvaluateJavaScriptAsync(script));
            }
            Log.Info("ProfessorChatBench", $"ReplayDone run={input.RunId} elapsedMs={clock.ElapsedMilliseconds}");
        }
        catch (Exception ex)
        {
            Log.Error("ProfessorChatBench", $"ReplayError run={input.RunId}: {ex}");
        }
    }
}

internal sealed record ReplayInput(int RunId, int IntervalMs, string[] Frames);
