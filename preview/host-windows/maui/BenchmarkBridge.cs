using System.Diagnostics;
using System.Text.Json;

namespace ProfessorChatBenchmarkMaui;

public sealed class BenchmarkBridge(HybridWebView view)
{
    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web);

    public Task<string> SeedAndRead(string encoded) => Task.Run(() =>
    {
        var input = Read<SeedInput>(encoded);
        var rows = HistoryStore.SeedAndRead(input);
        return JsonSerializer.Serialize(rows, JsonOptions);
    });

    public bool StartReplay(string encoded)
    {
        var input = Read<ReplayInput>(encoded);
        if (input.IntervalMs != 50 || input.Frames.Length > 77)
        {
            throw new ArgumentException("Invalid benchmark replay");
        }
        _ = ReplayAsync(input);
        return true;
    }

    private async Task ReplayAsync(ReplayInput input)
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
    }

    private static T Read<T>(string encoded) =>
        JsonSerializer.Deserialize<T>(Convert.FromBase64String(encoded), JsonOptions)
        ?? throw new ArgumentException("Invalid benchmark input");
}

internal sealed record ReplayInput(int RunId, int IntervalMs, string[] Frames);
