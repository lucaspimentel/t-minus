import SwiftUI
import Capacitor

// The app's entry point (Capacitor 9 boots iOS apps from SwiftUI). AppDelegate keeps the launch
// work and the APNs forwarding; SceneDelegate keeps the foreground check.
@main
struct TMinusApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) var appDelegate
    @ObservedObject private var bridge = BridgeHost.shared

    var body: some Scene {
        WindowGroup {
            CapacitorView()
                // A new id is a new bridge: the server switch (BridgeHost.reloadIfServerChanged).
                .id(bridge.generation)
                .ignoresSafeArea()
                // Cold and warm opens: Capacitor's App plugin events, then the card's and the
                // widget's `tminus://answer` links (TMinusPlugin.open).
                .onOpenURL { url in
                    SceneDelegateProxy.shared.handle(openURL: url)
                    TMinusPlugin.open(url)
                }
                .onContinueUserActivity(NSUserActivityTypeBrowsingWeb) { activity in
                    SceneDelegateProxy.shared.handle(userActivity: activity)
                }
        }
    }
}
