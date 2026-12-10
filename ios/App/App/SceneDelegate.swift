import UIKit

// SwiftUI owns the window (App.swift), and URLs reach App.swift's .onOpenURL: implementing
// scene(_:openURLContexts:) or scene(_:continue:) here would take that delivery away.
class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    // Back in the foreground: the server switch (ServerSwitch) may have changed in iOS Settings, or
    // staging's 2 h ended.
    func sceneWillEnterForeground(_ scene: UIScene) {
        BridgeHost.shared.reloadIfServerChanged()
    }
}
