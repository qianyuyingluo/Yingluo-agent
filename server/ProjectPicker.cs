using System;
using System.Runtime.InteropServices;
using System.Windows.Forms;

public static class ProjectPicker {
    [ComImport, Guid("DC1C5A9C-E88A-4DDE-A5A1-60F82A20AEF7")]
    class OpenDialog {}

    // IFileDialog slots through GetResult. Unused slots preserve the COM vtable.
    [ComImport, InterfaceType(ComInterfaceType.InterfaceIsIUnknown),
     Guid("42f85136-db7e-439c-85f1-e4075d135fc8")]
    interface IDialog {
        [PreserveSig] int Show(IntPtr owner);
        void SetFileTypes(); void SetFileTypeIndex(); void GetFileTypeIndex();
        void Advise(); void Unadvise();
        void SetOptions(uint flags);
        void GetOptions(out uint flags);
        void SetDefaultFolder(); void SetFolder(); void GetFolder(); void GetCurrentSelection();
        void SetFileName(); void GetFileName();
        void SetTitle([MarshalAs(UnmanagedType.LPWStr)] string title);
        void SetOkButtonLabel(); void SetFileNameLabel();
        void GetResult(out IItem item);
    }
    [ComImport, InterfaceType(ComInterfaceType.InterfaceIsIUnknown),
     Guid("43826d1e-e718-42ee-bc55-a1e261c37bfe")]
    interface IItem {
        void BindToHandler(); void GetParent();
        void GetDisplayName(uint format, [MarshalAs(UnmanagedType.LPWStr)] out string path);
    }
    public static string Pick(string title) {
        using (var owner = new Form {
            TopMost = true, ShowInTaskbar = false, Opacity = 0,
            StartPosition = FormStartPosition.CenterScreen
        }) {
            owner.Show();
            owner.Activate();
            var dialog = (IDialog)new OpenDialog();
            uint options;
            dialog.GetOptions(out options);
            // FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM | FOS_PATHMUSTEXIST | FOS_DONTADDTORECENT
            dialog.SetOptions(options | 0x20 | 0x40 | 0x800 | 0x2000000);
            dialog.SetTitle(title);
            int result = dialog.Show(owner.Handle);
            if (result == unchecked((int)0x800704c7)) return "";
            Marshal.ThrowExceptionForHR(result);
            IItem item;
            dialog.GetResult(out item);
            string path;
            item.GetDisplayName(0x80058000, out path);
            return path;
        }
    }
}
