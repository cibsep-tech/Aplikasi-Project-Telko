/* ============================================================
   App bootstrap — daftarkan halaman ke router core
   ============================================================ */
import { start } from './core.js';
import {
  pageDashboard, pagePengajuan, pageSubmission, pageApprovals,
  pageJurnal, pageRekap, pageMasterRegional, pageMasterUsers,
  pageMasterApproval, pageAkun, pagePengaturan,
  pageBukuBesarAkun, pageBukuBesarPenerima, pageBukuBesarProject, pageRincianPemakaian, pageKaryawan,
} from './pages.js';
import { pageImportJurnal, pageKosongkanJurnal, pageKosongkanPengajuan } from './pages-admin.js';

start({
  dashboard: pageDashboard,
  pengajuan: pagePengajuan,
  'pengajuan-baru': pageSubmission,
  'pengajuan-detail': pageSubmission,
  persetujuan: pageApprovals,
  jurnal: pageJurnal,
  rekap: pageRekap,
  'master-regional': pageMasterRegional,
  'master-pengguna': pageMasterUsers,
  'master-approval': pageMasterApproval,
  akun: pageAkun,
  pengaturan: pagePengaturan,
  'buku-besar-akun': pageBukuBesarAkun,
  'buku-besar-penerima': pageBukuBesarPenerima,
  'buku-besar-project': pageBukuBesarProject,
  'rincian-pemakaian': pageRincianPemakaian,
  karyawan: pageKaryawan,
  'import-jurnal': pageImportJurnal,
  'kosongkan-jurnal': pageKosongkanJurnal,
  'kosongkan-pengajuan': pageKosongkanPengajuan,
});
