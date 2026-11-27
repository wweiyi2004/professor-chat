namespace ProfessorChatBenchmarkMaui;

public static class MauiProgram
{
    public static MauiApp CreateMauiApp() =>
        MauiApp.CreateBuilder().UseMauiApp<BenchmarkApp>().Build();
}

public sealed class BenchmarkApp : Application
{
    protected override Window CreateWindow(IActivationState? activationState)
    {
        var view = new HybridWebView { HybridRoot = "benchmark", DefaultFile = "index.html" };
        view.SetInvokeJavaScriptTarget(new BenchmarkBridge(view));
        view.WebViewInitialized += (_, args) =>
        {
            if (args.PlatformArgs?.Sender is not { } webView)
            {
                return;
            }
            webView.NavigationCompleted += async (_, navigation) =>
            {
                if (!navigation.IsSuccess || webView.Source != "https://0.0.0.1/")
                {
                    return;
                }
                using var stream = typeof(BenchmarkApp).Assembly
                    .GetManifestResourceStream("ProfessorChatBenchmark.Bridge.js")
                    ?? throw new InvalidOperationException("Missing benchmark bridge");
                using var reader = new StreamReader(stream);
                await webView.ExecuteScriptAsync(await reader.ReadToEndAsync());
            };
        };
        var window = new Window(new ContentPage { Content = view })
        {
            Title = "Professor Chat Benchmark MAUI",
            Width = 960,
            Height = 740,
        };
        return window;
    }
}
