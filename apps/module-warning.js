export class ModuleWarning {
    static show() {
        return foundry.applications.api.DialogV2.prompt({
            window: { title: "Where have my features gone?" },
            content: `<p>Some features of Monk's Little Details are now maintained as separate modules:</p>
                <ul>
                    <li>Actor sounds — Monk's Sound Enhancements</li>
                    <li>Bloodsplats — Monk's Bloodsplats</li>
                    <li>Chat timer — Monk's Chat Timer</li>
                    <li>Combat marker — Monk's Combat Marker</li>
                    <li>Combat details — Monk's Combat Details</li>
                </ul>`,
            position: { width: 500 },
            ok: { label: "Close" }
        });
    }
}
