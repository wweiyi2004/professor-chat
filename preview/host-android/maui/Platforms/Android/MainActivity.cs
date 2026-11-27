using Android.App;
using Android.Content.PM;
using Android.OS;
using Android.Util;

namespace ProfessorChatBenchmarkMaui;

[Activity(
    Theme = "@style/Maui.SplashTheme",
    MainLauncher = true,
    LaunchMode = LaunchMode.SingleTop,
    ConfigurationChanges = ConfigChanges.ScreenSize | ConfigChanges.Orientation | ConfigChanges.UiMode | ConfigChanges.ScreenLayout | ConfigChanges.SmallestScreenSize | ConfigChanges.Density)]
public class MainActivity : MauiAppCompatActivity
{
    protected override void OnCreate(Bundle? savedInstanceState)
    {
        if (Intent?.GetBooleanExtra("benchmark_devtools", false) == true)
        {
            Android.Webkit.WebView.SetWebContentsDebuggingEnabled(true);
        }
        var nowElapsed = SystemClock.ElapsedRealtime();
        var nowEpoch = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        var procStartElapsed = Process.StartElapsedRealtime;
        var procStartEpoch = nowEpoch - (nowElapsed - procStartElapsed);
        Log.Info(
            "ProfessorChatBench",
            $"host=MAUI procStartElapsedMs={procStartElapsed} createElapsedMs={nowElapsed} procStartEpochMs={procStartEpoch}"
        );
        base.OnCreate(savedInstanceState);
    }
}
