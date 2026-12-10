import SwiftUI
import Capacitor

// The bridge view controller in SwiftUI: a MainViewController, so the app's plugins and the
// server switch work as before.
struct CapacitorView: UIViewControllerRepresentable {
    func makeUIViewController(context: Context) -> MainViewController {
        let vc = MainViewController()
        BridgeHost.shared.current = vc
        return vc
    }

    func updateUIViewController(_ vc: MainViewController, context: Context) {}
}

// Which bridge is loaded, and a new one when the server switch (ServerSwitch) no longer matches it.
final class BridgeHost: ObservableObject {
    static let shared = BridgeHost()

    @Published private(set) var generation = 0
    weak var current: MainViewController?

    // A new bridge on the wanted server (production or staging) when it isn't the loaded one.
    func reloadIfServerChanged() {
        guard let vc = current, vc.loadedStaging != ServerSwitch.staging else { return }
        generation += 1
    }
}
