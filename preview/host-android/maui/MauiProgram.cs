using System.Diagnostics.CodeAnalysis;
using Android.Graphics;
using Android.Webkit;
using Microsoft.Maui.Handlers;

namespace ProfessorChatBenchmarkMaui;

public static class MauiProgram
{
    public static MauiApp CreateMauiApp()
    {
        if (OperatingSystem.IsAndroidVersionAtLeast(26))
        {
            HybridWebViewHandler.Mapper.PrependToMapping(nameof(IHybridWebView.HybridRoot), (handler, _) =>
            {
                if (handler.PlatformView is Android.Webkit.WebView webView &&
                    webView.WebViewClient is not BenchmarkWebViewClient)
                {
                    webView.SetWebViewClient(new BenchmarkWebViewClient(webView.WebViewClient, InjectBridgeAsync));
                }
            });
        }
        return MauiApp.CreateBuilder().UseMauiApp<BenchmarkApp>().Build();
    }

    internal static async Task InjectBridgeAsync(Android.Webkit.WebView webView)
    {
        using var stream = typeof(BenchmarkApp).Assembly
            .GetManifestResourceStream("ProfessorChatBenchmark.Bridge.js")
            ?? throw new InvalidOperationException("Missing benchmark bridge");
        using var reader = new StreamReader(stream);
        var script = await reader.ReadToEndAsync();
        MainThread.BeginInvokeOnMainThread(() => webView.EvaluateJavascript(script, null));
    }

    private sealed class BenchmarkWebViewClient(
        Android.Webkit.WebViewClient? inner,
        Func<Android.Webkit.WebView, Task> onLoaded) : Android.Webkit.WebViewClient
    {
        public override WebResourceResponse? ShouldInterceptRequest(
            Android.Webkit.WebView? view,
            IWebResourceRequest? request) =>
            inner?.ShouldInterceptRequest(view, request) ?? base.ShouldInterceptRequest(view, request);

        public override bool ShouldOverrideUrlLoading(
            Android.Webkit.WebView? view,
            IWebResourceRequest? request) =>
            inner?.ShouldOverrideUrlLoading(view, request) ?? base.ShouldOverrideUrlLoading(view, request);

        public override void OnPageStarted(
            Android.Webkit.WebView? view,
            string? url,
            Bitmap? favicon)
        {
            base.OnPageStarted(view, url, favicon);
            inner?.OnPageStarted(view, url, favicon);
        }

        public override void OnPageFinished(Android.Webkit.WebView? view, string? url)
        {
            base.OnPageFinished(view, url);
            inner?.OnPageFinished(view, url);
            if (view is not null && url is not null && url.StartsWith("https://0.0.0.1/", StringComparison.Ordinal))
            {
                _ = onLoaded(view);
            }
        }

        public override void OnReceivedError(
            Android.Webkit.WebView? view,
            IWebResourceRequest? request,
            WebResourceError? error)
        {
            base.OnReceivedError(view, request, error);
            inner?.OnReceivedError(view, request, error);
        }

        public override void OnReceivedHttpError(
            Android.Webkit.WebView? view,
            IWebResourceRequest? request,
            WebResourceResponse? errorResponse)
        {
            base.OnReceivedHttpError(view, request, errorResponse);
            inner?.OnReceivedHttpError(view, request, errorResponse);
        }

        public override bool OnRenderProcessGone(
            Android.Webkit.WebView? view,
            RenderProcessGoneDetail? detail) =>
            OperatingSystem.IsAndroidVersionAtLeast(26) && inner is not null
                ? inner.OnRenderProcessGone(view, detail)
                : base.OnRenderProcessGone(view, detail);
    }
}

public sealed class BenchmarkApp : Application
{
    [DynamicDependency(DynamicallyAccessedMemberTypes.PublicMethods, typeof(BenchmarkBridge))]
    protected override Window CreateWindow(IActivationState? activationState)
    {
        var view = new HybridWebView { HybridRoot = "benchmark", DefaultFile = "index.html" };
        view.SetInvokeJavaScriptTarget(new BenchmarkBridge(view));
        return new Window(new ContentPage { Content = view })
        {
            Title = "Professor Chat Benchmark MAUI",
        };
    }
}
